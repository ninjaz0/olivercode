import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { endTree, launchPlan } from "../../agents/src/process.ts";

export interface RunRequest {
  command: string;
  args: string[];
  cwd: string;
  homeDir: string;
  path: string;
  signal: AbortSignal;
}

export type Runner = (request: RunRequest) => Promise<{ exitCode: number; stdout: string }>;
export type Downloader = (request: {
  url: string;
  signal: AbortSignal;
  progress: (percent: number) => void;
}) => Promise<Uint8Array>;

export function interrupted(signal: AbortSignal) {
  return new ServiceError(signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled");
}

// A stalled provider must not keep the service queue locked. Providers also receive
// the signal so they can stop I/O and terminate their own child processes.
export async function abortable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw interrupted(signal);
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(interrupted(signal));
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([work(), stopped.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// Keep only a bounded version response. Never forward stdout/stderr to events or errors.
export const runProgram: Runner = async ({ command, args, cwd, homeDir, path, signal }) => {
  if (!isAbsolute(command) || !isAbsolute(cwd)) throw new ServiceError("invalid_path");
  const plan = launchPlan(command, args, process.platform);
  const env: NodeJS.ProcessEnv = { HOME: homeDir, PATH: path };
  if (process.platform === "win32") env.USERPROFILE = homeDir;
  // A version probe or vendor installer does not need agent credentials.
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(tmp|temp|tmpdir|lang|lc_\w+|user|username|shell|comspec|systemroot|windir|programfiles(\(x86\))?|programdata|localappdata|appdata|processor_architecture|pathext|psmodulepath|https?_proxy|no_proxy|ssl_cert_(file|dir))$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  env.NoDefaultCurrentDirectoryInExePath = "1";
  signal.throwIfAborted();
  const child = spawn(plan.file, plan.args, {
    cwd,
    env,
    shell: false,
    stdio: "pipe",
    windowsHide: true,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
    detached: plan.detached,
  });
  child.stdin.on("error", () => {});
  child.stdin.end();
  child.stderr.resume();
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (args[0] === "--version" && stdout.length < 4096)
      stdout += chunk.slice(0, 4096 - stdout.length);
  });
  return new Promise((resolve, reject) => {
    const stop = () => {
      void endTree(child).catch(() => reject(new ServiceError("stop_failed")));
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => reject(new ServiceError("run_failed")));
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      resolve({ exitCode: code ?? -1, stdout });
    });
  });
};

// The supplied native runner settles after its own child has stopped. External
// providers may stall even after an abort, so bound their response time as well.
export function runWithSignal(run: Runner, request: RunRequest) {
  if (run === runProgram) return run(request);
  return abortable(request.signal, () => run(request));
}

export const maxScriptSize = 2 * 1024 * 1024;
