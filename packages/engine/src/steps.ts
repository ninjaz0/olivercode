import { setImmediate } from "node:timers/promises";
import type { AppSettings, Entry } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { active } from "./state.ts";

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
              if ((step.endedAt ?? step.at) >= cutoff) continue;
              const task = db.get("tasks", step.taskId);
              if (task && !active(task.state) && task.state !== "queued")
                this.ledger.saveEntry(trim(step));
            }
          });
        const last = page.at(-1);
        if (!last || page.length < batch) break;
        cursor = last.position;
      }
    }
  }
}
