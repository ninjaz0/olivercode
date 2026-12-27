import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { Launch } from "./config.ts";

const systemTool = (name: string) =>
  win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);

// Only packaged launcher arguments enter cmd.exe. User prompts travel over stdin.
// Quote for the CRT, then escape cmd metacharacters, including the quote delimiters.
function cmdArgument(value: string) {
  if (/[\r\n\0%]/.test(value)) throw new Error("invalid_batch_argument");
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(/[\s"&|<>()^!]/g, "^$&");
}
export function launchPlan(command: string, args: string[], platform: NodeJS.Platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
    if (/["%\r\n\0]/.test(command)) throw new Error("invalid_batch_path");
    const body = [`"${command}"`, ...args.map(cmdArgument)].join(" ");
    return {
      file: systemTool("cmd.exe"),
      args: ["/d", "/v:off", "/s", "/c", `"${body}"`],
      windowsVerbatimArguments: true,
      detached: false,
    };
  }
  return { file: command, args, windowsVerbatimArguments: false, detached: platform !== "win32" };
}
export function startChild(config: Launch, cwd: string) {
  const { file, args, ...flags } = launchPlan(config.command, config.args ?? [], process.platform);
  const child = spawn(file, args, {
    ...flags,
    cwd,
    windowsHide: true,
    shell: false,
    env: { ...process.env, ...config.env },
    stdio: "pipe",
  });
  child.stderr.resume();
  // A crashed peer can close stdin while a reply is being written.
  child.stdin.on("error", () => {});
  return child;
}
export function killPlan(pid: number, platform: NodeJS.Platform) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("invalid_pid");
  return platform === "win32"
    ? { file: systemTool("taskkill.exe"), args: ["/PID", String(pid), "/T", "/F"] }
    : { group: -pid };
}
export async function endTree(child: ChildProcessWithoutNullStreams) {
  if (!child.pid) return;
  const plan = killPlan(child.pid, process.platform);
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (plan.group !== undefined) {
    try {
      process.kill(plan.group, "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  } else if (!exited()) {
    try {
      await promisify(execFile)(plan.file, plan.args, { windowsHide: true, timeout: 5000 });
    } catch {
      if (!exited()) throw new Error("tree_termination_failed");
    }
  }
  if (!exited()) await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}
