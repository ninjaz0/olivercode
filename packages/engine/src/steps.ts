import { setImmediate } from "node:timers/promises";
import {
  type AppSettings,
  type Entry,
  RAW_INPUT_LIMIT,
  type Response,
} from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

import type { StoredStep } from "./store.ts";

type Days = AppSettings["keepStepsDays"];
type Tool = Extract<Entry, { kind: "tool" }>;
const day = 86400000;
const batch = 16;

function lines(text: string) {
  let count = text && !text.endsWith("\n") ? 1 : 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

function trimTool(step: Tool): Tool {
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

// Only the display record is bounded. Approval and snapshot data are
// independent, so reducing a large diff cannot authorize or change a write.
export function storedTool(step: Tool): Tool {
  const title =
    step.title.length > 2048 ? `${step.title.slice(0, 2048).toWellFormed()}…` : step.title;
  const excess =
    (step.rawInput?.length ?? 0) > RAW_INPUT_LIMIT || (step.command?.length ?? 0) > RAW_INPUT_LIMIT;
  let bytes = 0;
  for (const diff of step.diffs) {
    bytes += Buffer.byteLength(diff.oldText ?? "") + Buffer.byteLength(diff.newText);
    if (bytes > 128 * 1024) return trimTool({ ...step, title });
  }
  if (excess)
    return {
      ...step,
      title,
      rawInput: step.rawInput?.slice(0, RAW_INPUT_LIMIT).toWellFormed(),
      rawInputTruncated: true,
      command: (step.command?.length ?? 0) > RAW_INPUT_LIMIT ? undefined : step.command,
    };
  return step.title === title ? step : { ...step, title };
}
function trimmed(step: StoredStep) {
  return step.kind === "tool" ? step.trimmed : !step.text;
}
function trim(step: StoredStep): StoredStep {
  return step.kind === "tool" ? trimTool(step) : { ...step, text: "", attachments: undefined };
}

export class StepRetention {
  private readonly ledger: Ledger;
  private days: Days;
  private previews: AppSettings["keepPreviewDays"];
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private generation = 0;
  private closed = false;
  private readonly estimates = new Map<string, symbol>();

  constructor(ledger: Ledger, days: Days = 0, previews: AppSettings["keepPreviewDays"] = 30) {
    this.previews = previews;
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
  configure(days = this.days, previews = this.previews) {
    if (this.days === days && previews === this.previews) return this.running;
    this.previews = previews;
    this.days = days;
    this.generation++;
    this.running = undefined;
    return this.clean();
  }
  async clean() {
    if ((!this.days && !this.previews) || this.closed) return;
    if (this.running) return this.running;
    const generation = this.generation;
    this.running = this.sweep(generation, Date.now()).finally(() => {
      if (generation === this.generation) this.running = undefined;
    });
    return this.running;
  }
  private eligible(step: StoredStep, cutoff: number) {
    if (
      trimmed(step) ||
      (step.kind === "tool" ? (step.endedAt ?? step.at) : step.at) >= cutoff ||
      (step.kind === "tool" && step.status !== "completed" && step.status !== "cancelled")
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
    return (
      turn?.taskId === task.taskId &&
      (step.kind !== "message" || (turn.endedAt ?? step.at) < cutoff) &&
      (turn.state === "completed" || turn.state === "stopped")
    );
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
  private async sweep(generation: number, now: number) {
    const db = this.ledger.db;
    for (const source of ["entries", "events"] as const) {
      let cursor = 0;
      for (;;) {
        await setImmediate();
        if (generation !== this.generation) return;
        const page = db.stepPage(source, cursor, batch, !!this.days, !!this.previews);
        const candidates = page.filter(({ step }) => step && !trimmed(step));
        if (candidates.length)
          db.transaction(() => {
            for (const { position, step } of candidates) {
              if (!step) continue;
              if (step.kind === "message" && step.role === "assistant") {
                if (source === "events") {
                  const saved = db.get("entries", step.entryId);
                  if (saved?.kind === "message" && !saved.visual)
                    db.replaceStepEvent(position, { ...step, visual: undefined });
                } else if (this.eligible(step, now - this.previews * day)) db.removePreview(step);
                continue;
              }
              if (source === "events") {
                // A crash between passes can leave earlier versions in replay.
                // Scrub only versions whose canonical step was already trimmed.
                const saved = db.get("entries", step.entryId);
                if (
                  (step.kind === "tool" && saved?.kind === "tool" && saved.trimmed) ||
                  (step.kind === "message" &&
                    saved?.kind === "message" &&
                    saved.role === "thought" &&
                    !saved.text)
                )
                  db.replaceStepEvent(position, trim(step));
                continue;
              }
              if (this.eligible(step, now - this.days * day)) this.ledger.saveEntry(trim(step));
            }
          });
        const last = page.at(-1);
        if (!last || page.length < batch) break;
        cursor = last.position;
      }
    }
  }
}
