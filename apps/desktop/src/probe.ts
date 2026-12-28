// Each operation gets its own environment. No process-wide mutation of the
// engine's HOME, PATH or proxy configuration while projects are running.
import { setGlobalProxyFromEnv } from "node:http";
import { parentPort, workerData } from "node:worker_threads";
import {
  downloadBinary,
  downloadScript,
  type RunRequest,
  readLatest,
  runProgram,
} from "@olivercode/setup";

type Job =
  | { type: "run"; request: Omit<RunRequest, "signal"> }
  | { type: "download" | "binary" | "latest"; url: string };
const port = parentPort;
if (!port) throw new Error("missing_port");
const job = workerData as Job;
const stop = new AbortController();
port.once("message", () => stop.abort());
try {
  if (job.type === "run") {
    const result = await runProgram({ ...job.request, signal: stop.signal });
    port.postMessage({ type: "result", result });
  } else {
    setGlobalProxyFromEnv();
    const result =
      job.type === "latest"
        ? await readLatest(job.url, stop.signal)
        : await (job.type === "binary" ? downloadBinary : downloadScript)({
            url: job.url,
            signal: stop.signal,
            progress: (percent) => port.postMessage({ type: "progress", percent }),
          });
    port.postMessage({ type: "result", result });
  }
} catch {
  port.postMessage({ type: "failed" });
} finally {
  port.close();
}
