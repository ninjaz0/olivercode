import { setImmediate } from "node:timers/promises";
import type { AppSettings, Entry, Response } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

type Days = AppSettings["keepStepsDays"];
type Tool = Extract<Entry, { kind: "tool" }>;
const day = 86400000;
const batch = 16;

function lines(text: string) {
  let count = text && !text.endsWith("\n") ? 1 : 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

function trim(step: Tool): Tool {
  const { rawInput, command, diffs = [], ...rest } = step;
  return {
    ...rest,
    trimmed: true,
    detailsMissing: true,
    rawInputTruncated: false,
    paths: Array.from(new Set([...(step.paths ?? []), ...diffs.map((d) => d.path)])),
    diffs: [],
    diffLines: diffs.map(({ path, oldText, newText }) => ({
      path,
      oldLines: oldText == null ? undefined : lines(oldText),
      newLines: lines(newText),
    })),
  };
}

export class StepRetention {
  private readonly ledger: Ledger;
  private days: Days;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private generation = 0;
  private closed = false;
  private readonly estimates = new Map<string, symbol>();

  constructor(ledger: Ledger, days: Days = 0) {
    this.ledger = ledger;
    this.days = days;
  }
  start() {
    const background = () => {
      // A failed page rolls back. Retry on the next sweep or explicit cleanup.
      void this.clean().catch(() => {});
    };
    this.timer = setInterval(background, day).unref();
    background();
  }
  close() {
    this.closed = true;
    this.estimates.clear();
    this.generation++;
    clearInterval(this.timer);
  }
  configure(days: Days) {
    if (this.days === days) return this.running;
    this.days = days;
    this.generation++;
    this.running = undefined;
    return this.clean();
  }
  async clean() {
    if (!this.days || this.closed) return;
    if (this.running) return this.running;
    const generation = this.generation;
    this.running = this.sweep(generation, Date.now() - this.days * day).finally(() => {
      if (generation === this.generation) this.running = undefined;
    });
    return this.running;
  }
  private eligible(step: Tool, cutoff: number) {
    if (
      step.trimmed ||
      (step.endedAt ?? step.at) >= cutoff ||
      (step.status !== "completed" && step.status !== "cancelled")
    )
      return false;
    const { db } = this.ledger;
    const task = db.get("tasks", step.taskId);
    if (
      !task ||
      (task.state !== "completed" && task.state !== "stopped") ||
      task.pending ||
      task.planReady ||
      task.goal?.state === "active" ||
      task.autoResume ||
      task.recording ||
      this.ledger.queue(step.taskId).length ||
      this.ledger.project(task.workDir).recoveryPending
    )
      return false;
    // A later success on the same task does not make a failed turn disposable.
    const turn = db.get("turns", step.turnId)?.turn;
    return turn?.taskId === task.taskId && (turn.state === "completed" || turn.state === "stopped");
  }
  cancel(requestId: string) {
    return this.estimates.delete(requestId);
  }
  async estimate(requestId: string, days: Days = this.days): Promise<Response> {
    const result = {
      type: "step_estimate" as const,
      requestId,
      days,
      count: 0,
      bytes: 0,
      cancelled: false,
    };
    if (!days) return result;
    if (this.estimates.has(requestId)) throw new Error("estimate_in_progress");
    if (this.estimates.size >= 4) throw new Error("too_many_estimates");
    const run = Symbol();
    this.estimates.set(requestId, run);
    const cutoff = Date.now() - days * day;
    let oldestAt: number | undefined;
    let cursor = 0;
    try {
      for (;;) {
        await setImmediate();
        if (this.estimates.get(requestId) !== run)
          return { ...result, count: 0, bytes: 0, cancelled: true };
        const page = this.ledger.db.stepPage("entries", cursor, batch);
        for (const { step, position } of page) {
          cursor = position;
          if (!step || !this.eligible(step, cutoff)) continue;
          result.count++;
          oldestAt = Math.min(oldestAt ?? step.at, step.at);
          result.bytes += Math.max(
            0,
            Buffer.byteLength(JSON.stringify(step)) - Buffer.byteLength(JSON.stringify(trim(step))),
          );
        }
        if (page.length < batch) return { ...result, oldestAt };
      }
    } finally {
      if (this.estimates.get(requestId) === run) this.estimates.delete(requestId);
    }
  }
  private async sweep(generation: number, cutoff: number) {
    const db = this.ledger.db;
    for (const source of ["entries", "events"] as const) {
      let cursor = 0;
      for (;;) {
        await setImmediate();
        if (generation !== this.generation) return;
        const page = db.stepPage(source, cursor, batch);
        const candidates = page.filter(({ step }) => step && !step.trimmed);
        if (candidates.length)
          db.transaction(() => {
            for (const { position, step } of candidates) {
              if (!step) continue;
              if (source === "events") {
                // A crash between passes can leave earlier versions in replay.
                // Scrub only versions whose canonical step was already trimmed.
                const saved = db.get("entries", step.entryId);
                if (saved?.kind === "tool" && saved.trimmed)
                  db.replaceStepEvent(position, trim(step));
                continue;
              }
              if (this.eligible(step, cutoff)) this.ledger.saveEntry(trim(step));
            }
          });
        const last = page.at(-1);
        if (!last || page.length < batch) break;
        cursor = last.position;
      }
    }
  }
}
