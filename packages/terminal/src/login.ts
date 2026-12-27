import { isAbsolute, win32 } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { launchPlan } from "../../agents/src/process.ts";

export interface LoginCommand {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwdParent?: string;
}

// node-pty quotes arrays using the Windows CRT algorithm. For batch shims
// preserve the already escaped cmd.exe command line as one verbatim string.
export function loginPlan(command: LoginCommand, platform: NodeJS.Platform) {
  const win = platform === "win32";
  if (!(win ? win32.isAbsolute(command.file) : isAbsolute(command.file)))
    throw new ServiceError("invalid_command");
  const plan = launchPlan(command.file, command.args, platform);
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "PROGRAMDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "DISPLAY",
    "XAUTHORITY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "PATH",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, command.env);
  if (win) env.NoDefaultCurrentDirectoryInExePath = "1";
  return {
    file: plan.file,
    args: plan.windowsVerbatimArguments ? plan.args.join(" ") : plan.args,
    env,
  };
}
