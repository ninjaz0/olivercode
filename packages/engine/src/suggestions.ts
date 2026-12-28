import { setTimeout as delay } from "node:timers/promises";
import type { EngineQuery, Response, Task } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { exhausted } from "./reminders.ts";
import type { TextJobs } from "./text-jobs.ts";

type Request = Extract<EngineQuery, { type: "suggest_prompt" }>;
type Slot = {
  turnId: string;
  revision: number;
  dismissed: boolean;
  native?: string;
  ready: PromiseWithResolvers<void>;
};
// No draft or suggestion is written to the engine event log or task history.
export class Suggestions {
  private readonly ledger: Ledger;
  private readonly jobs: TextJobs;
  private readonly slots = new Map<string, Slot>();
  constructor(ledger: Ledger, jobs: TextJobs) {
    this.ledger = ledger;
    this.jobs = jobs;
  }
  clear() {
    for (const slot of this.slots.values()) slot.ready.resolve();
    this.slots.clear();
  }
  private hasDraft(taskId: string) {
    const draft = this.ledger.db.get("drafts", JSON.stringify([taskId, "main"]))?.body;
    return draft?.kind === "composer" && !!(draft.text || draft.parts.length || draft.editing);
  }
  draftChanged(taskId: string) {
    const slot = this.slots.get(taskId);
    if (slot && this.hasDraft(taskId)) {
      slot.dismissed = true;
      slot.ready.resolve();
    }
  }
  start(task: Task, requested: boolean, native: boolean) {
    this.slots.get(task.taskId)?.ready.resolve();
    this.slots.delete(task.taskId);
    if (
      !requested ||
      !this.jobs.enabled("suggestion") ||
      task.sideOf ||
      task.delegate ||
      task.scheduleId ||
      task.goal?.state === "active" ||
      exhausted(task.quota) ||
      this.ledger.queue(task.taskId).length
    )
      return false;
    const ready = Promise.withResolvers<void>();
    if (!native) ready.resolve();
    const oldest = this.slots.keys().next().value;
    if (oldest && this.slots.size >= 100) this.slots.delete(oldest);
    this.slots.set(task.taskId, { turnId: task.turnId, revision: -1, ready, dismissed: false });
    return native;
  }
  receive(taskId: string, turnId: string, text?: string) {
    const slot = this.slots.get(taskId);
    if (!slot || slot.turnId !== turnId || slot.dismissed) return;
    slot.native = text && text.length <= 320 ? text.trim() : undefined;
    if (slot.native) slot.ready.resolve();
  }
  async query(q: Request): Promise<Response> {
    const { taskId, turnId, revision } = q;
    const empty = { type: q.type, taskId, turnId, revision };
    const slot = this.slots.get(taskId);
    if (!slot || slot.turnId !== turnId || slot.revision > revision) return empty;
    slot.revision = revision;
    if (q.dismiss || !q.empty) {
      slot.dismissed = true;
      slot.ready.resolve();
    }
    const valid = () => {
      if (
        slot.dismissed ||
        slot.revision !== revision ||
        this.slots.get(taskId) !== slot ||
        !this.jobs.enabled("suggestion")
      )
        return false;
      const t = this.ledger.db.get("tasks", taskId);
      if (
        !t ||
        t.turnId !== turnId ||
        t.delegate ||
        this.ledger.db.helpers.sent(turnId) > 0 ||
        !t.sessionId ||
        t.box !== "active" ||
        t.state !== "completed" ||
        !t.endedAt ||
        Date.now() - t.endedAt > 180000 ||
        t.endedAt > Date.now() ||
        t.pending ||
        t.planReady ||
        t.recording ||
        t.goal?.state === "active" ||
        exhausted(t.quota) ||
        this.hasDraft(taskId) ||
        this.ledger.queue(taskId).length
      )
        return false;
      const row = this.ledger.turn(taskId, turnId);
      return (
        !row.turn.helperNotice &&
        !row.turn.undone &&
        !row.turn.undonePaths.length &&
        row.turn.mode === "do" &&
        row.plan.suggest === true
      );
    };
    if (!valid()) return empty;
    const wait = new AbortController();
    try {
      await Promise.race([slot.ready.promise, delay(1400, undefined, { signal: wait.signal })]);
    } finally {
      wait.abort();
    }
    if (!valid()) return empty;
    const entries = this.ledger.db
      .all("entries", taskId)
      .filter((e) => e.turnId === turnId)
      .filter((e) => e.kind === "message");
    const user = entries.find((e) => e.role === "user");
    if (!user || entries.some((e) => e.role === "steering") || user.attachments?.length)
      return empty;
    const usable = (text?: string) =>
      !!text &&
      text !== user.text.trim() &&
      Array.from(text).length <= 160 &&
      !/[\r\n]|^[/]|^[.。…\s]+$/.test(text);
    if (usable(slot.native))
      return { ...empty, text: slot.native, source: "native", extraUsage: false };
    const answer = entries
      .filter((e) => e.role === "assistant")
      .map((e) => e.text)
      .join("")
      .trim();
    if (!answer) return empty;
    const result = await this.jobs.run({
      id: `suggest/${turnId}`,
      purpose: "suggestion",
      project: this.ledger.task(taskId).projectDir,
      input: JSON.stringify({
        user: Array.from(user.text).slice(0, 450).join(""),
        answer: Array.from(answer).slice(-900).join(""),
      }),
      valid,
    });
    if (!valid() || !usable(result.text)) return empty;
    return { ...empty, text: result.text, source: "model", extraUsage: true };
  }
}
