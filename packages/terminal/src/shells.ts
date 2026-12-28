import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { ServiceError, type ShellId } from "@olivercode/contracts";
import { systemTool } from "./tree.ts";

export interface Shell {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}
export function loginShell(platform: NodeJS.Platform = process.platform): Shell {
  if (platform === "win32")
    return { file: systemTool("WindowsPowerShell\\v1.0\\powershell.exe"), args: ["-NoLogo"] };
  return {
    file: userInfo().shell || process.env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
    args: ["-l"],
  };
}

function installed(file: string) {
  try {
    if (!isAbsolute(file) || !statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Do not resolve an executable through the working directory or a project's PATH.
export async function availableShells(env: NodeJS.ProcessEnv, demo: boolean) {
  const found = new Map<ShellId, Shell>();
  function add(id: ShellId, file: string, args: string[]) {
    if (installed(file) && !found.has(id)) found.set(id, { file, args, env });
  }
  if (process.platform === "win32") {
    const profiles = demo ? ["-NoProfile"] : [];
    const programs = process.env.ProgramFiles || "C:\\Program Files";
    add("powershell", loginShell().file, ["-NoLogo", ...profiles]);
    add("pwsh", join(programs, "PowerShell/7/pwsh.exe"), ["-NoLogo", ...profiles]);
    add("cmd", systemTool("cmd.exe"), ["/d", "/k", systemTool("chcp.com"), "65001"]);
    const bash = demo ? ["--noprofile", "--norc", "-i"] : ["--login", "-i"];
    add("git-bash", join(programs, "Git/bin/bash.exe"), bash);
    const user = process.env.LOCALAPPDATA;
    if (user) add("git-bash", join(user, "Programs/Git/bin/bash.exe"), bash);
    const git = found.get("git-bash");
    if (git) git.env = { ...env, CHERE_INVOKING: "1", LANG: "zh_CN.UTF-8" };
    const wsl = systemTool("wsl.exe");
    // A stub on a machine with no installed distribution is not a usable shell.
    if (!demo && installed(wsl)) {
      try {
        const { stdout } = await promisify(execFile)(wsl, ["--list", "--quiet"], {
          windowsHide: true,
          timeout: 1800,
          maxBuffer: 32768,
          encoding: "buffer",
        });
        if (stdout.toString("utf16le").trim()) add("wsl", wsl, []);
      } catch {
        // Disabled feature or first-run setup pending.
      }
    }
  } else {
    for (const name of ["zsh", "bash", "fish", "sh"] as const) {
      const args = !demo
        ? ["-l", "-i"]
        : name === "fish"
          ? ["--no-config", "-i"]
          : name === "bash"
            ? ["--noprofile", "--norc", "-i"]
            : name === "zsh"
              ? ["-f", "-i"]
              : ["-i"];
      for (const dir of ["/bin", "/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"])
        add(name, join(dir, name), args);
    }
  }
  return found;
}

export async function chooseShell(base: Shell, id: ShellId | undefined, demo: boolean) {
  const shell = id ? (await availableShells(base.env ?? process.env, demo)).get(id) : base;
  if (!shell || !isAbsolute(shell.file)) throw new ServiceError("invalid_shell");
  if (process.platform === "win32" && /[\\/](?:powershell|pwsh)\.exe$/i.test(shell.file)) {
    return {
      ...shell,
      args: [
        ...shell.args,
        "-NoExit",
        "-Command",
        "[Console]::InputEncoding=[Console]::OutputEncoding=$OutputEncoding=[Text.UTF8Encoding]::new($false)",
      ],
    };
  }
  return shell;
}
