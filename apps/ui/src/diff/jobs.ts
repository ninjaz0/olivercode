import type { DiffPage } from "./display.ts";
import type { Job } from "./worker.ts";

const waiting = new Set<() => void>();
const idle: Worker[] = [];
let active = 0;
let scheduled = false;
function pump() {
  // Let React cancel the entire previous batch before starting more work.
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    while (active < 2 && waiting.size) waiting.values().next().value?.();
  });
}

// A running Myers comparison cannot service a cancel message. Terminating that worker
// also frees its copy of the file, while completed workers can reuse the language tables.
export function schedule(job: Job, finish: (result: DiffPage | null) => void) {
  let worker: Worker | undefined;
  function release(discard: boolean) {
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    if (discard) worker.terminate();
    else idle.push(worker);
    worker = undefined;
    active--;
    pump();
  }
  function failed() {
    release(true);
    finish(null);
  }
  function run() {
    waiting.delete(run);
    try {
      worker =
        idle.pop() ?? new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      active++;
      worker.onmessage = ({ data }: MessageEvent<DiffPage>) => {
        release(false);
        finish(data);
      };
      worker.onmessageerror = worker.onerror = failed;
      worker.postMessage(job);
    } catch {
      failed();
    }
  }
  waiting.add(run);
  pump();
  return () => {
    waiting.delete(run);
    release(true);
  };
}
