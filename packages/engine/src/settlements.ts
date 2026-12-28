import { randomUUID } from "node:crypto";
import type { EngineCommand, Response, Task } from "@olivercode/contracts";
import { busyParents } from "./delegates.ts";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import { active } from "./state.ts";

const day = 86400000;
type Confirm = Extract<EngineCommand, { type: "confirm_settlement" }>;
type Undo = Extract<EngineCommand, { type: "undo_settlement" }>;
type Preview = { days: number; expires: number; revisions: Map<string, string> };

export interface SettlementPolicy {
  allowed(id: string, merged: boolean): boolean;
  listen(fn: (merged?: Set<string>) => Promise<void>): () => void;
}
export class Settlements {
  private readonly policy?: SettlementPolicy;
  private unsubscribe?: () => void;
  private readonly ledger: Ledger;
  private readonly changing: Set<string>;
  private readonly copies: () => Promise<Response>;
  private readonly previews = new Map<string, Preview>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private days = 0;
  private generation = 0;
  private closed = false;
  constructor(
    ledger: Ledger,
    changing: Set<string>,
    copies: () => Promise<Response>,
    policy?: SettlementPolicy,
  ) {
    this.policy = policy;
    this.ledger = ledger;
    this.changing = changing;
    this.copies = copies;
  }
  private enabled() {
    return this.days > 0 && this.ledger.db.get("settlement", "consent")?.days === this.days;
  }
  configure(days: number) {
    if (this.days !== days) this.generation++;
    this.days = days;
    const db = this.ledger.db;
    const prior = db.get("settlement", "consent");
    if (prior && prior.days !== days) db.transaction(() => db.remove("settlement", "consent"));
  }
  start(days: number) {
    this.configure(days);
    const tick = () => {
      if (this.closed || this.running || !this.enabled()) return;
      // Missed intervals coalesce after sleep. A failed scan leaves the box unchanged.
      this.running = this.apply()
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          this.running = undefined;
        });
    };
    this.unsubscribe = this.policy?.listen(async (merged) => {
      if (!merged) return tick();
      while (this.running) await this.running;
      if (this.closed) return;
      this.running = this.apply(undefined, undefined, merged)
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          this.running = undefined;
        });
      await this.running;
    });
    this.timer = setInterval(tick, 30 * 60000).unref();
    tick();
  }
  async close() {
    this.closed = true;
    this.unsubscribe?.();
    clearInterval(this.timer);
    await this.running;
  }
  private eligible(days: number, clean?: Set<string>, merged?: Set<string>) {
    const { db } = this.ledger;
    const all = db.all("tasks");
    const parents = busyParents(all, this.changing);
    const occupied = new Set(
      all
        .filter((t) => active(t.state) || t.state === "queued" || this.changing.has(t.taskId))
        .map((t) => pathKey(t.workDir)),
    );
    const cutoff = Date.now() - days * day;
    return all.filter(
      (t) =>
        (!merged || merged.has(t.taskId)) &&
        (!this.policy || this.policy.allowed(t.taskId, !!merged)) &&
        !t.sideOf &&
        !t.delegate &&
        !parents.has(t.taskId) &&
        !t.scheduleId &&
        t.box === "active" &&
        t.state === "completed" &&
        !t.pinned &&
        !t.neverSettle &&
        !t.unread &&
        !t.pending &&
        !t.planReady &&
        !t.backgroundCommands?.length &&
        !t.backgroundResume &&
        t.goal?.state !== "active" &&
        !t.autoResume &&
        !t.recording &&
        t.updatedAt <= cutoff &&
        !occupied.has(pathKey(t.workDir)) &&
        !this.ledger.queue(t.taskId).length &&
        ((!t.workspace && pathKey(t.workDir) === pathKey(t.projectDir)) ||
          t.workspace?.kind === "folder" ||
          t.workspace?.state === "removed" ||
          (t.workspace?.state === "ready" && (!clean || clean.has(pathKey(t.workDir))))),
    );
  }
  private async cleanCopies(days: number, merged?: Set<string>) {
    const clean = new Set<string>();
    if (
      this.eligible(days, undefined, merged).some(
        (t) => t.workspace?.kind === "copy" && t.workspace.state === "ready",
      )
    ) {
      const result = await this.copies();
      if (result.type === "copies")
        for (const copy of result.copies) if (!copy.unsaved) clean.add(pathKey(copy.workDir));
    }
    return clean;
  }
  private revision(task: Task) {
    return JSON.stringify([task.turnId, task.updatedAt, task.workDir, task.title]);
  }
  async preview(days: number): Promise<Response> {
    const tasks = this.eligible(days, await this.cleanCopies(days));
    const now = Date.now();
    for (const [id, p] of this.previews)
      if (p.expires <= now || this.previews.size >= 20) this.previews.delete(id);
    const previewId = randomUUID();
    this.previews.set(previewId, {
      days,
      expires: now + 10 * 60000,
      revisions: new Map(tasks.map((t) => [t.taskId, this.revision(t)])),
    });
    return {
      type: "settlement_preview",
      days,
      previewId,
      candidates: tasks.map((t) => ({
        taskId: t.taskId,
        title: t.title,
        lastActivityAt: t.updatedAt,
        reason: "idle_completed",
      })),
    };
  }
  batches(): Response {
    const grouped = new Map<string, { batchId: string; at: number; taskIds: string[] }>();
    for (const t of this.ledger.db.all("tasks")) {
      if (t.box !== "settled" || !t.settledBy) continue;
      const item = grouped.get(t.settledBy) ?? {
        batchId: t.settledBy,
        at: t.settledAt ?? t.updatedAt,
        taskIds: [],
      };
      item.taskIds.push(t.taskId);
      grouped.set(item.batchId, item);
    }
    return {
      type: "settlement_batches",
      confirmedDays: this.enabled() ? this.days : 0,
      batches: [...grouped.values()].sort((a, b) => b.at - a.at),
    };
  }
  async confirm(command: Confirm) {
    const preview = this.previews.get(command.previewId);
    if (!preview || !this.days || preview.days !== this.days) throw new Error("stale_preview");
    this.previews.delete(command.previewId);
    const receipt = await this.apply(command, preview);
    if (!receipt) throw new Error("stale_preview");
    return receipt;
  }
  private async apply(command?: Confirm, preview?: Preview, merged?: Set<string>) {
    const { ledger, generation } = this;
    const days = merged ? 0 : this.days;
    const clean = await this.cleanCopies(days, merged);
    if (
      this.closed ||
      generation !== this.generation ||
      (preview ? preview.expires <= Date.now() : !merged && !this.enabled())
    )
      return;
    return ledger.db.transaction(() => {
      if (command) ledger.db.put("settlement", "consent", { days });
      const settlementId = randomUUID();
      const affected: string[] = [];
      const now = Date.now();
      for (const task of this.eligible(days, clean, merged)) {
        if (preview && preview.revisions.get(task.taskId) !== this.revision(task)) continue;
        ledger.saveTask(
          { ...task, box: "settled", settledBy: settlementId, settledAt: now },
          task.updatedAt,
        );
        affected.push(task.taskId);
      }
      if (command)
        return ledger.receipt(command, "done", {
          settlementId: affected.length ? settlementId : undefined,
          affected,
        });
    });
  }
  undo(command: Undo) {
    const { ledger } = this;
    return ledger.db.transaction(() => {
      const affected: string[] = [];
      for (const task of ledger.db.all("tasks")) {
        if (task.box !== "settled" || task.settledBy !== command.batchId) continue;
        ledger.saveTask({ ...task, box: "active", settledBy: undefined, settledAt: undefined });
        affected.push(task.taskId);
      }
      return ledger.receipt(command, "done", { affected });
    });
  }
}
