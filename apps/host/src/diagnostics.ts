import { type LocalDiagnostics, ServiceError } from "@olivercode/contracts";
import { type Call, errorCode } from "../../desktop/src/wire.ts";

export function observe() {
  const records: LocalDiagnostics["records"] = [];
  const failures: LocalDiagnostics["failures"] = [];
  const samples: LocalDiagnostics["samples"] = [];
  let seq = 0;
  let last = performance.now();
  let cpu = process.cpuUsage();
  function sample() {
    const now = performance.now();
    const delta = process.cpuUsage(cpu);
    samples.push({
      at: Date.now(),
      cpu: Math.round((delta.user + delta.system) / Math.max(1, now - last) / 10),
      memory: process.memoryUsage.rss(),
    });
    cpu = process.cpuUsage();
    last = now;
    if (samples.length > 120) samples.shift();
  }
  sample();
  const timer = setInterval(sample, 5000);
  timer.unref();
  function record(operation: string, elapsed: number, error?: string) {
    const row = { seq: ++seq, operation, elapsed, at: Date.now(), error };
    records.unshift(row);
    if (records.length > 200) records.pop();
    if (error) {
      failures.unshift(row);
      if (failures.length > 40) failures.pop();
    }
  }
  return {
    close: () => clearInterval(timer),
    instrument<A extends unknown[], T>(run: (call: Call, ...args: A) => Promise<T>) {
      return (call: Call, ...args: A) => this.measure(call, () => run(call, ...args));
    },
    async measure<T>(call: Call, run: () => Promise<T>) {
      const started = performance.now();
      let failure: string | undefined;
      try {
        const value = await run();
        if (value && typeof value === "object" && "status" in value && value.status === "failed")
          failure = "operation_failed";
        return value;
      } catch (e) {
        failure = errorCode(e);
        throw e;
      } finally {
        const kind =
          call.service === "engine" &&
          call.input &&
          typeof call.input === "object" &&
          "type" in call.input
            ? call.input.type
            : call.method;
        if (call.service !== "local")
          record(`${call.service}.${kind}`, Math.round(performance.now() - started), failure);
      }
    },
    failedTask(error?: string) {
      record("engine.task", 0, errorCode(new ServiceError(error ?? "task_failed")));
    },
    read(): LocalDiagnostics {
      const groups = new Map<string, number[]>();
      for (const r of records) {
        if (r.elapsed < 500) continue;
        const bucket = groups.get(r.operation) ?? [];
        bucket.push(r.elapsed);
        groups.set(r.operation, bucket);
      }
      const slow = [...groups]
        .map(([operation, times]) => ({
          operation,
          count: times.length,
          maximum: Math.max(...times),
          average: Math.round(times.reduce((s, x) => s + x, 0) / times.length),
        }))
        .sort((a, b) => b.maximum - a.maximum);
      return { records: [...records], samples: [...samples], failures: [...failures], slow };
    },
  };
}
