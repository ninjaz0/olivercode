import { fork } from "node:child_process";
import { ServiceError, type SpeechLanguage } from "@olivercode/contracts";

export type Request =
  | { type: "start"; language: SpeechLanguage; words: string[]; dropFillers: boolean }
  | { type: "push"; pcm: string }
  | { type: "finish" };

export interface Launch {
  worker: string;
  executable: string;
  dataDir: string;
  timeoutMs?: number;
}

// Only one call crosses the pipe at a time. Discard both the pipe and all
// pending work when a native call fails, even if the process has not exited yet.
export function launch(options: Launch, failed: () => void) {
  const { SystemRoot, WINDIR, TMP, TEMP, TMPDIR, LANG } = process.env;
  const child = fork(options.worker, [], {
    cwd: options.dataDir,
    execPath: options.executable,
    execArgv: [],
    env: { SystemRoot, WINDIR, TMP, TEMP, TMPDIR, LANG, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
  });
  const exited = Promise.withResolvers<void>();
  let pending: PromiseWithResolvers<string> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let dead = false;
  function stop(code = "speech_failed") {
    if (dead) return;
    dead = true;
    clearTimeout(timer);
    pending?.reject(new ServiceError(code));
    pending = undefined;
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    failed();
  }
  child.once("close", () => {
    stop();
    exited.resolve();
  });
  child.on("error", () => stop());
  child.once("disconnect", () => stop());
  child.on("message", (value: unknown) => {
    if (!pending || typeof value !== "string" || value.length > 100000) return stop();
    clearTimeout(timer);
    pending.resolve(value);
    pending = undefined;
  });
  return {
    exited: exited.promise,
    stop,
    async call(message: Request) {
      if (dead || pending) throw new ServiceError("speech_failed");
      pending = Promise.withResolvers<string>();
      const { promise } = pending;
      timer = setTimeout(() => stop("speech_timeout"), options.timeoutMs ?? 20000);
      try {
        child.send(message, (error) => {
          if (error) stop();
        });
      } catch {
        stop();
      }
      return promise;
    },
  };
}
