import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { ServiceError } from "@olivercode/contracts";
import { z } from "zod";

const flag = "--olivercode-folder=";
export function folderArgument(args: readonly string[], cwd: string) {
  const value = args.find((a) => a.startsWith(flag))?.slice(flag.length);
  return value ? resolve(cwd, value) : undefined;
}

export function commandScript(executable: string, windows: boolean, entry?: string) {
  if (windows) {
    // An ASCII batch file works under any console code page. Pass the Unicode
    // folder through the environment, never as part of a PowerShell program.
    const exe = Buffer.from(executable).toString("base64");
    return [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      'set "OLIVERCODE_FOLDER=%~f1"',
      ...(entry
        ? [
            "if not defined OLIVERCODE_FOLDER goto cli",
            'if not exist "%OLIVERCODE_FOLDER%\\." goto cli',
            'set "OC_SECOND=%~2"',
            "if not defined OC_SECOND goto folder",
            ":cli",
            'set "ELECTRON_RUN_AS_NODE=1"',
            'for /f "tokens=2 delims=:" %%i in (\'chcp\') do set "OC_CODEPAGE=%%i"',
            "chcp 65001 >nul",
            `"${executable.replaceAll("%", "%%")}" "${entry.replaceAll("%", "%%")}" --olivercode-installed %*`,
            'set "OC_EXIT=%errorlevel%"',
            "chcp %OC_CODEPAGE% >nul",
            "exit /b %OC_EXIT%",
            ":folder",
          ]
        : []),
      "if not defined OLIVERCODE_FOLDER (echo Usage: olivercode folder & exit /b 2)",
      `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $app=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${exe}')); $dir=$env:OLIVERCODE_FOLDER.Replace([char]92,[char]47); if(!(Test-Path -LiteralPath $dir -PathType Container)){throw 'Folder not found'}; Start-Process -FilePath $app -ArgumentList ([string][char]34 + '${flag}' + $dir + [char]34)"`,
      "",
    ].join("\r\n");
  }
  const app = `'${executable.replaceAll("'", "'\\''")}'`;
  const cli = entry
    ? `if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then
  ELECTRON_RUN_AS_NODE=1 exec ${app} '${entry.replaceAll("'", "'\\''")}' --olivercode-installed "$@"
fi
`
    : "";
  return `#!/bin/sh
${cli}unset ELECTRON_RUN_AS_NODE
if [ "$#" -ne 1 ]; then echo '用法  olivercode 文件夹' >&2; exit 2; fi
case "$1" in /*) dir=$1 ;; *) dir=$PWD/$1 ;; esac
if [ ! -d "$dir" ]; then echo "找不到文件夹  $dir" >&2; exit 1; fi
nohup ${app} "${flag}$dir" </dev/null >/dev/null 2>&1 &
`;
}

// Read the unexpanded user value. Do not copy the machine PATH or expand
// references like %USERPROFILE% into a permanent entry.
const registryScript = String.raw`
$ErrorActionPreference='Stop'
$key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$path=$key.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$bin=$env:OLIVERCODE_BIN
$parts=if($path){ $path.Split(';') }
if($env:OLIVERCODE_CHANGE -eq 'add'){
  foreach($p in $parts){ if([Environment]::ExpandEnvironmentVariables($p).Trim('"').TrimEnd('\') -ieq $bin){ return } }
  $next=if($path){$path+';'+$bin}else{$bin}
}else{
  $list=[Collections.Generic.List[string]]::new()
  foreach ($p in $parts){ $list.Add($p) }
  $index=$list.LastIndexOf($bin)
  if($index -lt 0){return}
  $list.RemoveAt($index)
  $next=$list -join ';'
}
$kind=if($null -eq $path){[Microsoft.Win32.RegistryValueKind]::ExpandString}else{$key.GetValueKind('Path')}
Add-Type -Namespace OC -Name Notify -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h,uint m,System.UIntPtr w,string p,uint flags,uint ms,out System.UIntPtr result);'
if($next){$key.SetValue('Path',$next,$kind)}else{$key.DeleteValue('Path',$false)}
$result=[UIntPtr]::Zero
[void][OC.Notify]::SendMessageTimeout([IntPtr]65535,26,[UIntPtr]::Zero,'Environment',2,1500,[ref]$result)
'updated'
`;
async function editPath(bin: string, add: boolean) {
  if (bin.includes(";")) throw new ServiceError("invalid_folder");
  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const { stdout } = await promisify(execFile)(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", registryScript],
    {
      windowsHide: true,
      env: { ...process.env, OLIVERCODE_BIN: bin, OLIVERCODE_CHANGE: add ? "add" : "remove" },
    },
  );
  return stdout.trim() === "updated";
}
const profile = z.enum([
  ".zshrc",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".profile",
  ".config/fish/config.fish",
  "PATH",
]);
type Profile = z.infer<typeof profile>;
const receipt = z.object({
  digest: z.string(),
  profile: profile.optional(),
  created: z.boolean().optional(),
});
type Receipt = z.infer<typeof receipt>;
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
async function info(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return undefined;
  });
}
async function startup(home: string, shell: string, platform: string): Promise<Profile> {
  switch (basename(shell)) {
    case "zsh":
      return ".zshrc";
    case "fish":
      return ".config/fish/config.fish";
    case "bash":
      if (platform !== "darwin") return ".bashrc";
      for (const name of [".bash_profile", ".bash_login", ".profile"] as const)
        if (await info(join(home, name))) return name;
      return ".bash_profile";
    default:
      return ".profile";
  }
}
function marker(file: Profile) {
  const set = file.endsWith("fish")
    ? 'fish_add_path --path --append "$HOME/.local/bin"'
    : 'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$PATH:$HOME/.local/bin" ;; esac';
  return Buffer.from(`\n# OliverCode CLI\n${set}\n# End OliverCode CLI\n`);
}
async function changeProfile(home: string, file: Profile, install: boolean, created = false) {
  const path = join(home, file);
  const stat = await info(path);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new ServiceError("command_profile");
  const previous = stat ? await readFile(path) : Buffer.alloc(0);
  const section = marker(file);
  const i = previous.indexOf(section);
  if (install) {
    if (i >= 0) return {};
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, section, { flag: stat ? "a" : "wx", mode: 0o600 });
    return { profile: file, created: !stat };
  }
  if (i < 0 || !stat) return {};
  const next = Buffer.concat([previous.subarray(0, i), previous.subarray(i + section.length)]);
  const temp = join(dirname(path), `.oc-${randomUUID()}`);
  try {
    await writeFile(temp, next, { flag: "wx", mode: stat.mode & 0o777 });
    if (!(await readFile(path)).equals(previous)) throw new ServiceError("changed");
    if (created && !next.length) await unlink(path);
    else await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return {};
}
export interface CommandLocation {
  platform: string;
  home: string;
  dataDir: string;
  executable: string;
  entry?: string;
  paths: string[];
  shell: string;
  windowsPath?: typeof editPath;
}
export function terminalCommand({
  platform,
  home,
  dataDir,
  executable,
  entry,
  paths,
  shell,
  windowsPath = editPath,
}: CommandLocation) {
  const windows = platform === "win32";
  const bin = windows ? join(dataDir, "bin") : join(home, ".local", "bin");
  const name = windows ? "olivercode.cmd" : "olivercode";
  const path = join(bin, name);
  const record = join(dataDir, "terminal-command.json");
  const script = commandScript(executable, windows, entry);
  const files = windows
    ? [name, "olivercode", "olivercode.exe", "olivercode.bat", "olivercode.com", "olivercode.ps1"]
    : [name];
  async function owner() {
    const stamp = await info(record);
    if (!stamp?.isFile()) return;
    const saved = receipt.parse(JSON.parse(await readFile(record, "utf8")));
    const file = await info(path);
    if (
      file &&
      (!file.isFile() || file.size > 65536 || digest(await readFile(path)) !== saved.digest)
    )
      return;
    return saved;
  }
  async function status() {
    const saved = await owner();
    if (saved) return { state: "installed", path, profile: saved.profile } as const;
    if ((await info(record)) || (await info(path)))
      return { state: "conflict", path, profile: undefined } as const;
    const setup = windows
      ? "PATH"
      : paths.includes(bin)
        ? undefined
        : await startup(home, shell, platform);
    return { state: "ready", path, profile: setup } as const;
  }
  let busy = false;
  async function change(enabled: boolean) {
    if (busy) throw new ServiceError("busy");
    busy = true;
    try {
      const current = await status();
      if (current.state === "conflict") throw new ServiceError("command_conflict");
      if (enabled === (current.state === "installed")) return;
      if (!enabled) {
        const saved = await owner();
        if (!saved) throw new ServiceError("command_conflict");
        if (saved.profile === "PATH" && windows) await windowsPath(bin, false);
        else if (saved.profile && saved.profile !== "PATH" && !windows)
          await changeProfile(home, saved.profile, false, saved.created);
        if (!(await owner())) throw new ServiceError("command_conflict");
        if (await info(path)) await unlink(path);
        await unlink(record);
        return;
      }
      for (const dir of new Set([...paths, bin])) {
        if (!isAbsolute(dir)) continue;
        for (const file of files)
          if (await info(join(dir, file))) throw new ServiceError("command_conflict");
      }
      await mkdir(bin, { recursive: true, mode: 0o700 });
      await writeFile(path, script, { flag: "wx", mode: 0o700 });
      const saved: Receipt = { digest: digest(script) };
      let written = false;
      try {
        await writeFile(record, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
        written = true;
        if (windows) {
          if (await windowsPath(bin, true)) saved.profile = "PATH";
        } else if (current.profile)
          Object.assign(saved, await changeProfile(home, current.profile, true));
        if (saved.profile) await writeFile(record, JSON.stringify(saved), { mode: 0o600 });
      } catch (error) {
        if (saved.profile === "PATH") await windowsPath(bin, false);
        else if (saved.profile) await changeProfile(home, saved.profile, false, saved.created);
        if (written) await unlink(record);
        if ((await info(path))?.isFile() && digest(await readFile(path)) === saved.digest)
          await unlink(path);
        throw error;
      }
    } finally {
      busy = false;
    }
  }
  return { status, change };
}
export function userCommand(home: string, dataDir: string) {
  const paths = (process.env.PATH ?? "").split(delimiter);
  if (process.platform === "darwin")
    paths.push("/opt/homebrew/bin", "/usr/local/bin", join(home, "bin"));
  return terminalCommand({
    platform: process.platform,
    home,
    dataDir,
    executable: process.execPath,
    entry: join(__dirname, "cli.mjs"),
    paths,
    shell: process.env.SHELL ?? (process.platform === "darwin" ? "zsh" : "bash"),
  });
}
