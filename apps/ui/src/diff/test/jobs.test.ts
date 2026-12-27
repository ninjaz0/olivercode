import assert from "node:assert/strict";
import { test } from "node:test";
import type { DiffPage } from "../display.ts";
import { schedule } from "../jobs.ts";
import type { Job } from "../worker.ts";

test("取消整批对比时不启动失效的排队任务，工作线程失败后可以重试", async () => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    terminated = false;
    onmessage?: (event: { data: DiffPage }) => void;
    onerror?: () => void;
    source?: string;
    constructor() {
      workers.push(this);
    }
    postMessage({ source }: Job) {
      this.source = source.path;
    }
    terminate() {
      this.terminated = true;
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
  try {
    const finished: string[] = [];
    const submit = (path: string) =>
      schedule({ source: { path, layout: "split", after: "ok" }, view: {} }, (result) =>
        finished.push(result ? path : "error"),
      );
    const batch = ["a", "b", "c", "d"].map(submit);
    await Promise.resolve();
    assert.deepEqual(
      workers.map((w) => w.source),
      ["a", "b"],
    );
    for (const cancel of batch) cancel();
    submit("new");
    await Promise.resolve();
    assert.deepEqual(
      workers.map((w) => w.source),
      ["a", "b", "new"],
    );
    assert.ok(workers.slice(0, 2).every((w) => w.terminated && !w.onmessage));
    workers[2]?.onerror?.();
    submit("retry");
    await Promise.resolve();
    workers[3]?.onmessage?.({ data: { rows: [], page: 0, pages: 0, matches: 0, coarse: false } });
    assert.deepEqual(finished, ["error", "retry"]);
    assert.equal(workers[2]?.terminated, true);
  } finally {
    if (original) Object.defineProperty(globalThis, "Worker", original);
    else Reflect.deleteProperty(globalThis, "Worker");
  }
});
