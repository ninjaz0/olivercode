import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { branchName, decode, fail, type Git, run, windows } from "./process.ts";

// Supplied by the desktop worker only. Simulation and tests without a fixture
// have no user profile, even when the process running them has one.
export type Machine = {
  home: string;
  xdg?: string;
  systemConfig?: string;
  installedGit?: string;
  gpg?: string;
  lfs?: string | [string, string];
  helpers?: Partial<Record<"manager" | "manager-core" | "osxkeychain" | "gh", string>>;
  ssh?: string;
  keyscan?: string | [string, string];
  agent?: string;
  appData?: string;
  localData?: string;
};

export function desktopMachine(home: string, env: NodeJS.ProcessEnv): Machine {
  const candidates = windows
    ? [env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")]
        .filter((p): p is string => !!p && isAbsolute(p))
        .map((p) => join(p, "Git", "cmd", "git.exe"))
    : ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"];
  const gpg = (
    windows
      ? [
          join(env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "gpg.exe"),
          join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "GnuPG", "bin", "gpg.exe"),
        ]
      : ["/opt/homebrew/bin/gpg", "/usr/local/bin/gpg", "/usr/bin/gpg"]
  ).find((p) => existsSync(p));
  const dirs = windows
    ? [
        join(env.ProgramFiles ?? "C:\\Program Files", "Git", "mingw64", "bin"),
        join(env.ProgramFiles ?? "C:\\Program Files", "Git", "ucrt64", "bin"),
        join(env.ProgramFiles ?? "C:\\Program Files", "GitHub CLI"),
      ]
    : [
        "/usr/bin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/Library/Developer/CommandLineTools/usr/libexec/git-core",
      ];
  const tool = (name: string, paths = dirs) =>
    paths.map((dir) => join(dir, name + (windows ? ".exe" : ""))).find((path) => existsSync(path));
  const system = windows
    ? [join(env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH")]
    : ["/usr/bin"];
  return {
    home,
    lfs: tool(
      "git-lfs",
      windows ? [...dirs, join(env.ProgramFiles ?? "C:\\Program Files", "Git LFS")] : dirs,
    ),
    ssh: tool("ssh", system),
    keyscan: tool("ssh-keyscan", system),
    helpers: {
      manager: tool("git-credential-manager"),
      "manager-core": tool("git-credential-manager-core"),
      osxkeychain: tool("git-credential-osxkeychain"),
      gh: tool("gh"),
    },
    agent: env.SSH_AUTH_SOCK,
    appData: env.APPDATA,
    localData: env.LOCALAPPDATA,
    gpg,
    xdg: env.XDG_CONFIG_HOME,
    installedGit: candidates.find((p) => existsSync(p)),
  };
}
export function profile(m: Machine): NodeJS.ProcessEnv {
  return {
    HOME: m.home,
    USERPROFILE: m.home,
    XDG_CONFIG_HOME: m.xdg ?? join(m.home, ".config"),
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    LC_ALL: "C",
    GIT_CONFIG_SYSTEM: m.systemConfig,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "",
  };
}
export async function machineSettings(git: Git, m?: Machine) {
  const result = new Map<string, string>();
  if (!m) return result;
  // Query only the allowlist in an empty directory. Let Git resolve system,
  // XDG, global and include order. Never import the config into a Git worker.
  const { bytes } = await run(
    m.installedGit ?? git.exe,
    [
      "config",
      "--includes",
      "--null",
      "--get-regexp",
      "^(core\\.(autocrlf|eol|excludesfile)|init\\.defaultbranch|user\\.(name|email))$",
    ],
    {
      cwd: git.home,
      env: { ...profile(m), GIT_CEILING_DIRECTORIES: join(git.home, "..") },
      accept: [1],
      limit: 256 * 1024,
    },
  );
  for (const row of decode(bytes).split("\0")) {
    if (!row) continue;
    const cut = row.indexOf("\n");
    const key = cut < 0 ? row : row.slice(0, cut);
    let value = cut < 0 ? "true" : row.slice(cut + 1);
    if (/[\p{Cc}\p{Bidi_Control}]/u.test(value) || value.length > 4096) fail("unsafe_config");
    switch (key) {
      case "core.autocrlf":
        if (!/^(true|false|yes|no|on|off|0|1|input)$/i.test(value)) fail("unsafe_config");
        break;
      case "core.eol":
        if (!/^(crlf|lf|native)$/i.test(value)) fail("unsafe_config");
        break;
      case "core.excludesfile":
        if (value.startsWith("~/")) value = join(m.home, value.slice(2));
        if (!isAbsolute(value) || /^[\\/]{2}/.test(value)) fail("unsafe_config");
        break;
      case "init.defaultbranch":
        branchName(value);
        break;
      case "user.name":
      case "user.email":
        if (!value.trim() || value.length > 320 || /[<>]/.test(value)) continue;
        break;
      default:
        continue;
    }
    result.set(key, value);
  }
  return result;
}
