import { randomUUID } from "node:crypto";
import { type Command, type Entry, Task, Turn } from "@olivercode/contracts";
import { type Copies, CopyError } from "./copies.ts";
import type { Ledger } from "./ledger.ts";

type Branch = Extract<Command, { type: "branch" }>;

function copyable(e: Entry) {
  return (
    (e.kind === "message" && e.role !== "thought") ||
    (e.kind === "plan" && !!e.markdown && !e.removed) ||
    e.kind === "divider"
  );
}

function forkPoint(ledger: Ledger, task: Task, all: Entry[], kept: Entry[]) {
  const last = kept.at(-1);
  if (
    last?.kind !== "message" ||
    last.role !== "assistant" ||
    !last.messageId ||
    kept.some((e) => e.kind === "message" && e.attachments?.length) ||
    ledger.db.get("contexts", task.taskId) ||
    !ledger.db.get("agents", task.agentId)?.status.capabilities.fork
  )
    return;
  const { turn } = ledger.turn(task.taskId, last.turnId);
  if (!turn.sessionId || turn.state !== "completed" || turn.undone || turn.undonePaths.length)
    return;
  // A cursor may arrive after its anchor. It covers the whole message, never a
  // prefix of its chunks. Do not cross a later reset or change of agent.
  const later = all.slice(all.indexOf(last) + 1);
  if (
    later.some(
      (e) =>
        (e.kind === "divider" && e.divider !== "context_compacted") ||
        (e.turnId === last.turnId && e.kind === "message" && e.messageId === last.messageId),
    )
  )
    return;
  const cursor = all.findLast(
    (e) =>
      e.kind === "cursor" &&
      e.turnId === last.turnId &&
      e.cursor.canFork &&
      e.cursor.anchor?.position === "after" &&
      e.cursor.anchor.type === "agent_message" &&
      e.cursor.anchor.messageId === last.messageId,
  );
  if (cursor?.kind === "cursor") return { sessionId: turn.sessionId, cursor: cursor.cursor };
}

export async function branch(ledger: Ledger, copies: Copies, c: Branch) {
  const { db } = ledger;
  const taskId = c.newTaskId;
  if (db.get("tasks", taskId)) throw new Error("duplicate_task");
  const source = ledger.task(c.taskId);
  const all = db.all("entries", source.taskId);
  const end = c.entryId ? all.findIndex((e) => e.entryId === c.entryId) : all.length - 1;
  if (c.entryId && end < 0) throw new Error("unknown_message");
  const kept = all.slice(0, end + 1).filter(copyable);
  const point = forkPoint(ledger, source, all, kept);
  const turns = new Map<string, Turn>();
  const entries = kept.map((entry) => {
    let turn = turns.get(entry.turnId);
    if (!turn) {
      turn = Turn.parse({
        taskId,
        turnId: randomUUID(),
        state: "completed",
        startedAt: entry.at,
        endedAt: entry.at,
        skipped: [],
        undone: false,
      });
      turns.set(entry.turnId, turn);
    }
    turn.endedAt = Math.max(turn.endedAt ?? 0, entry.at);
    const copy = { ...entry, entryId: randomUUID(), taskId, turnId: turn.turnId };
    if (copy.kind === "message") delete copy.attachments;
    return copy;
  });
  const now = Date.now();
  const task = Task.parse({
    taskId,
    turnId: entries.at(-1)?.turnId ?? randomUUID(),
    state: "completed",
    title: source.title,
    agentId: source.agentId,
    modelId: source.modelId,
    settings: source.settings,
    configOptions: source.configOptions,
    groupId: source.groupId,
    projectDir: source.projectDir,
    workDir: source.projectDir,
    folderMissing: source.folderMissing,
    createdAt: now,
    updatedAt: now,
    quota: { kind: "unknown" },
    forkedFrom: source.taskId,
  });
  const receipt = db.transaction(() => {
    if (c.copy) copies.assign(task, c.copy);
    else copies.share(task, source);
    ledger.saveTask(task);
    for (const turn of turns.values()) ledger.saveTurn({ turn, plan: { text: "" } });
    for (const entry of entries) ledger.saveEntry(entry);
    db.put("contexts", taskId, "history", taskId);
    if (point) db.put("branches", taskId, point, taskId);
    return ledger.receipt(c, c.copy ? "accepted" : "done");
  });
  if (!c.copy) return receipt;
  try {
    await ledger.prepareCopy(copies, task);
    return db.transaction(() => ledger.receipt(c, "done"));
  } catch (error) {
    // Nothing was said there yet, so a task without its files is only in the way.
    return db.transaction(() => {
      db.deleteTask(taskId);
      return ledger.receipt(c, "failed", {
        error: error instanceof CopyError ? error.message : "copy_failed",
      });
    });
  }
}
