// One killable worker per open document. A timeout invalidates the whole parser,
// including requests that were already queued behind the slow one.
export class Session<Input, Output> {
  private worker: Worker;
  private sequence = 0;
  private stopped = false;
  private waiting = new Map<
    number,
    {
      resolve(value: Output): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(worker: Worker) {
    this.worker = worker;
    worker.onerror = worker.onmessageerror = () => this.stop();
    worker.onmessage = ({
      data,
    }: MessageEvent<{ id: number; result?: Output; error?: string }>) => {
      const request = this.waiting.get(data.id);
      if (!request) return;
      clearTimeout(request.timer);
      this.waiting.delete(data.id);
      if (data.result === undefined) request.reject(new Error(data.error));
      else request.resolve(data.result);
    };
  }
  request(input: Input, ms = 10000): Promise<Output> {
    return new Promise((resolve, reject) => {
      if (this.stopped || this.waiting.size >= 8) return reject(new Error("busy"));
      const id = ++this.sequence;
      this.waiting.set(id, { resolve, reject, timer: setTimeout(() => this.stop(), ms) });
      this.worker.postMessage({ id, input });
    });
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.worker.terminate();
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new Error("stopped"));
    }
    this.waiting.clear();
  }
}

export function serve<I, O>(parse: (input: I) => Promise<O> | O) {
  let pending = Promise.resolve();
  self.onmessage = ({ data: { id, input } }: MessageEvent<{ id: number; input: I }>) => {
    pending = pending.then(async () => {
      try {
        self.postMessage({ id, result: await parse(input) });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        self.postMessage({
          id,
          error: ["limit", "protected", "unsupported", "empty"].includes(reason)
            ? reason
            : "invalid",
        });
      }
    });
  };
}
