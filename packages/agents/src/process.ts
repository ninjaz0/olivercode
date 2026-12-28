import {
  ChildProcess,
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { type StopJob, windowsJob, windowsWord } from "../../launcher/job.ts";
import { networkEnvironment } from "../../launcher/proxy.ts";
import type { Launch } from "./config.ts";

const systemTool = (name: string) =>
  win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);

// Only packaged launcher arguments enter cmd.exe. User prompts travel over stdin.
// Quote for the CRT, then escape cmd metacharacters, including the quote delimiters.
function cmdArgument(value: string) {
  if (/[\r\n\0%]/.test(value)) throw new Error("invalid_batch_argument");
  const quoted = windowsWord(value);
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
const jobs = new WeakMap<ChildProcessWithoutNullStreams, StopJob>();

// ACP checks child.pid to distinguish a missing target from a broken peer.
// A successful spawn of the supervisor alone must not report it as installed.
function missingChild(): ChildProcessWithoutNullStreams {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdio: ChildProcessWithoutNullStreams["stdio"] = [
    stdin,
    stdout,
    stderr,
    undefined,
    undefined,
  ];
  const child = Object.assign(new ChildProcess(), { stdin, stdout, stderr, stdio });
  queueMicrotask(() => {
    child.emit("error", new Error("not_installed"));
    stdin.destroy();
    stdout.end();
    stderr.end();
    child.emit("close", -1, null);
  });
  return child;
}

export function spawnProgram(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const plan = launchPlan(command, args, process.platform);
  const job = windowsJob(
    plan.file,
    plan.windowsVerbatimArguments ? plan.args.join(" ") : plan.args,
  );
  if (job && win32.isAbsolute(plan.file) && !existsSync(plan.file)) return missingChild();
  const child = spawn(job?.file ?? plan.file, job ? [job.args] : plan.args, {
    cwd,
    windowsHide: true,
    shell: false,
    env: networkEnvironment(env),
    stdio: "pipe",
    detached: plan.detached,
    windowsVerbatimArguments: !!job || plan.windowsVerbatimArguments,
    ...(job ? { argv0: "oc-launch" } : {}),
  });
  if (job) jobs.set(child, job.stop);
  return child;
}
export function startChild(config: Launch, cwd: string) {
  const child = spawnProgram(config.command, config.args ?? [], cwd, {
    ...(config.isolatedEnv ? {} : process.env),
    ...config.env,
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
function exited(child: ChildProcessWithoutNullStreams) {
  return child.exitCode !== null || child.signalCode !== null;
}
async function waitForExit(child: ChildProcessWithoutNullStreams, ms: number) {
  if (exited(child)) return true;
  return new Promise<boolean>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      child.off("exit", finish);
      resolve(exited(child));
    };
    const timer = setTimeout(finish, ms);
    child.once("exit", finish);
  });
}
function signalGroup(group: number) {
  try {
    process.kill(group, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
export async function endTree(child: ChildProcessWithoutNullStreams) {
  if (!child.pid) return;
  const plan = killPlan(child.pid, process.platform);
  if (plan.group !== undefined) {
    try {
      signalGroup(plan.group);
    } catch (error) {
      // On Darwin stdout can reach EOF while the process group leader is
      // exiting. killpg then reports EPERM until waitpid reaps it. Only retry
      // after observing that exit, and still check for surviving descendants.
      if ((error as NodeJS.ErrnoException).code !== "EPERM" || !(await waitForExit(child, 500)))
        throw error;
      signalGroup(plan.group);
    }
  } else if (!exited(child)) {
    try {
      const stop = jobs.get(child);
      if (stop) await stop(child.pid);
      else await promisify(execFile)(plan.file, plan.args, { windowsHide: true, timeout: 5000 });
    } catch {
      if (!(await waitForExit(child, 500))) throw new Error("tree_termination_failed");
    }
  }
  if (!(await waitForExit(child, 5000))) throw new Error("tree_termination_failed");
}
