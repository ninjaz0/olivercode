import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, symlink, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

export function platformSettings(platform: NodeJS.Platform = process.platform) {
  const windows = platform === "win32";
  return {
    windows,
    ignoreCase: windows,
    nullFile: windows ? "NUL" : "/dev/null",
    posixMode: !windows,
  };
}
export const host = platformSettings();
// libuv reports f_type=0 for statfs on Windows. Confirm the drive type
// separately: even a normal drive letter may be a mapped network share.
async function windowsVolume(drive: string) {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const shell = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$volume = [System.IO.DriveInfo]::new($env:OLIVERCODE_DRIVE)",
    "$volume.DriveType.ToString()",
    "if ($volume.DriveType -in 'Fixed','Removable') { $volume.DriveFormat }",
  ].join("; ");
  const { stdout } = await promisify(execFile)(
    shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      cwd: system,
      env: { ...process.env, OLIVERCODE_DRIVE: drive },
      windowsHide: true,
      timeout: 5000,
      encoding: "utf8",
    },
  );
  const [type, format] = stdout.trim().split(/\r?\n/);
  if (!type || !format) return;
  return { type, format, dev: (await lstat(drive, { bigint: true })).dev };
}
export async function localNtfsDevice(
  root: string,
  platform: NodeJS.Platform = process.platform,
  probe: (
    drive: string,
  ) => Promise<{ type: string; format: string; dev: bigint } | undefined> = windowsVolume,
) {
  if (platform !== "win32") return;
  const drive = win32.parse(win32.normalize(root).replace(/^\\\\\?\\/, "")).root;
  if (!/^[A-Za-z]:\\$/.test(drive)) return; // Includes UNC and device paths.
  try {
    const volume = await probe(drive);
    if (
      volume &&
      ["Fixed", "Removable"].includes(volume.type) &&
      volume.format.toUpperCase() === "NTFS" &&
      volume.dev > 0n
    )
      return volume.dev;
  } catch {
    // Unavailable PowerShell, an offline drive or an unknown volume: read bytes.
  }
}
export async function canCreateLinks(
  directory: string,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform !== "win32") return true;
  const path = join(directory, randomUUID());
  try {
    await symlink("missing", native(path), "file");
  } catch {
    return false;
  }
  await unlink(native(path));
  return true;
}
export function native(path: string, platform: NodeJS.Platform = process.platform) {
  return platform === "win32" ? win32.toNamespacedPath(path) : path;
}
export function fileMode(mode: number, platform: NodeJS.Platform = process.platform) {
  return platform !== "win32" && (mode & 0o100) !== 0 ? ("100755" as const) : ("100644" as const);
}
export function isGit(name: string) {
  return /^(?:\.git|git~1)[ .]*(?::.*)?$/i.test(
    name.normalize("NFC").replace(/[\u200c-\u200f\ufeff]/g, ""),
  );
}
export function validPath(path: string, platform: NodeJS.Platform = process.platform) {
  return path
    .split("/")
    .every(
      (p) =>
        p !== "" &&
        p !== "." &&
        p !== ".." &&
        !isGit(p) &&
        !/[\\\0]/.test(p) &&
        (platform !== "win32" ||
          (!/[<>:"|?*]/.test(p) &&
            !/[ .]$/.test(p) &&
            !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p))),
    );
}
export function localLink(root: string, local: string, target: Buffer) {
  const path = target.toString();
  return (
    !host.windows &&
    Buffer.from(path).equals(target) &&
    !isAbsolute(path) &&
    !path.split(/[\\/]/).some(isGit) &&
    inside(root, resolve(dirname(local), path))
  );
}

export function inside(parent: string, child: string) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}
// Resolve all live paths through the same native binding. Windows expands
// 8.3 components from the file handle, not by guessing from the spelling.
export async function physicalPath(
  path: string,
  platform: NodeJS.Platform = process.platform,
  lookup: (path: string) => Promise<string> = realpath,
) {
  const api = platform === "win32" ? win32 : posix;
  if (!api.isAbsolute(path) || path.split(/[\\/]/).some(isGit)) throw new Error("invalid_root");
  const root = await lookup(native(path, platform));
  if (!api.isAbsolute(root) || root.split(/[\\/]/).some(isGit)) throw new Error("invalid_root");
  return root;
}
export async function canonical(path: string) {
  const root = await physicalPath(path);
  if (!(await lstat(native(root))).isDirectory()) throw new Error("invalid_root");
  return root;
}
// Check the existing ancestor before mkdir, including an alias that points
// into a project or its Git metadata. Invalid data paths must leave no files.
export async function prepareDataDir(path: string, project?: string) {
  if (!isAbsolute(path) || path.split(/[\\/]/).some(isGit)) throw new Error("invalid_root");
  const normalized = resolve(path);
  let parent = normalized;
  while (!(await stat(parent))) {
    if (dirname(parent) === parent) throw new Error("invalid_root");
    parent = dirname(parent);
  }
  const destination = resolve(await canonical(parent), relative(parent, normalized));
  if (project && (inside(project, destination) || inside(destination, project)))
    throw new Error("overlapping_data");
  await mkdir(native(destination), { recursive: true, mode: 0o700 });
  const actual = await canonical(destination);
  if (keyForRoot(actual) !== keyForRoot(destination)) throw new Error("data_path_changed");
  return actual;
}
// Keys are derived only from resolved roots. Never re-resolve a stored
// key: if a trusted directory is replaced with a link, its old identity
// must not move to the new target. Offline snapshot lookup also needs it.
export function keyForRoot(path: string, platform: NodeJS.Platform = process.platform) {
  const windows = platform === "win32";
  const api = windows ? win32 : posix;
  let key = api.normalize(path);
  if (windows)
    key = key
      .replace(/^\\\\\?\\UNC\\/i, "\\\\")
      .replace(/^\\\\\?\\/, "")
      .toLowerCase();
  return key === api.parse(key).root ? key : key.replace(windows ? /\\+$/ : /\/+$/, "");
}
export function code(e: unknown) {
  return (e as NodeJS.ErrnoException).code;
}
export async function stat(path: string) {
  try {
    return await lstat(native(path));
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") return;
    throw e;
  }
}
export async function retry<T>(fn: () => Promise<T>) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 3 || !["EBUSY", "EPERM", "EACCES"].includes(code(e) ?? "")) throw e;
      await delay(25 * (i + 1));
    }
  }
}
export async function syncDir(path: string) {
  if (host.windows) return;
  const dir = await open(path, constants.O_RDONLY);
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
export async function atomicJson(path: string, data: unknown) {
  const tmp = `${path}.${randomUUID()}`;
  await mkdir(dirname(path), { recursive: true });
  const f = await open(tmp, "wx", 0o600);
  try {
    try {
      await f.writeFile(JSON.stringify(data));
      await f.sync();
    } finally {
      await f.close();
    }
    await retry(() => rename(tmp, path));
    await syncDir(dirname(path));
  } finally {
    await rm(tmp, { force: true });
  }
}
