import { randomUUID } from "node:crypto";
import { type EngineCommand as Command, type Entry, Task, Turn } from "@olivercode/contracts";
import { branchSource } from "./branch-source.ts";
import { type Copies, CopyError } from "./copies.ts";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import type { Scheduler } from "./scheduler.ts";
import { archiveSides } from "./sides.ts";
import { active } from "./state.ts";

type Branch = Extract<Command, { type: "branch" }>;
type Move = Extract<Command, { type: "move_task" }>;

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

export async function moveTask(
  ledger: Ledger,
  copies: Copies,
  scheduler: Scheduler,
  changing: Set<string>,
  c: Move,
  root: string,
) {
  const source = ledger.task(c.taskId);
  if (source.turnId !== c.turnId) throw new Error("changed");
  if (source.scheduleId) throw new Error("schedule_in_use");
  if (pathKey(source.projectDir) === pathKey(root)) throw new Error("same_project");
  if (source.box !== "active") throw new Error("inactive_task");
  const family = [source, ...ledger.db.all("tasks").filter((t) => t.sideOf === source.taskId)];
  if (
    family.some(
      (t) =>
        changing.has(t.taskId) ||
        active(t.state) ||
        t.state === "queued" ||
        t.pending ||
        t.planReady ||
        t.goal?.state === "active" ||
        t.autoResume ||
        ledger.queue(t.taskId).length,
    )
  )
    throw new Error("task_busy");

  const release = scheduler.reserve(source.workDir, false, root);
  for (const task of family) changing.add(task.taskId);
  try {
    if (!source.workspace && pathKey(source.workDir) !== pathKey(source.projectDir))
      throw new Error("unsaved_copy");
    if (source.workspace?.kind === "copy" && source.workspace.state !== "removed") {
      const list = await copies.query({ type: "copies" }, scheduler);
      if (
        list.type !== "copies" ||
        !list.copies.some((r) => pathKey(r.workDir) === pathKey(source.workDir) && !r.unsaved)
      )
        throw new Error("unsaved_copy");
    }
    await Promise.all(family.map((t) => scheduler.discard(t.taskId)));
    await scheduler.trusted(root);
    // Re-read under the reservation. The archive, successor and receipt commit
    // together. No path, checkpoint or native session changes ownership.
    return await copyHistory(ledger, copies, c, root);
  } finally {
    for (const task of family) changing.delete(task.taskId);
    release();
  }
}

export function branch(ledger: Ledger, copies: Copies, c: Branch) {
  return copyHistory(ledger, copies, c, c.sideProject ?? ledger.task(c.taskId).projectDir);
}

async function copyHistory(ledger: Ledger, copies: Copies, c: Branch | Move, root: string) {
  const moving = c.type === "move_task";
  const copyOption = moving ? undefined : c.copy;
  const { db } = ledger;
  const taskId = c.newTaskId;
  if (db.get("tasks", taskId)) throw new Error("duplicate_task");
  const source = ledger.task(c.taskId);
  const all = db.all("entries", source.taskId);
  const end = moving ? all.length - 1 : branchSource(ledger, source, all, c);
  const undone = new Set(
    moving
      ? db
          .all("turns", source.taskId)
          .filter((r) => r.turn.undone || r.turn.undonePaths.length)
          .map((r) => r.turn.turnId)
      : [],
  );
  const kept = all
    .slice(0, end + 1)
    .filter((e) => copyable(e) && (e.kind === "divider" || !undone.has(e.turnId)));
  const point = moving || source.sideOf ? undefined : forkPoint(ledger, source, all, kept);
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
    peerDevice: source.peerDevice,
    agentId: source.agentId,
    modelId: source.modelId,
    settings: moving || source.sideOf ? {} : source.settings,
    configOptions: moving || source.sideOf ? [] : source.configOptions,
    ...(moving
      ? {
          pinned: source.pinned,
          pinnedAt: source.pinnedAt,
          titleEdited: source.titleEdited,
          manualOrder: source.manualOrder,
          batchId: source.batchId,
          neverSettle: source.neverSettle,
        }
      : {}),
    groupId: source.groupId,
    projectDir: root,
    workDir: root,
    folderMissing: moving || source.sideOf ? false : source.folderMissing,
    createdAt: now,
    updatedAt: now,
    quota: { kind: "unknown" },
    forkedFrom: source.sideOf ?? source.taskId,
  });
  const receipt = db.transaction(() => {
    if (moving || source.sideOf || copyOption) copies.assign(task, copyOption);
    else copies.share(task, source);
    if (moving) {
      source.box = "archived";
      source.pinned = false;
      source.pinnedAt = undefined;
      source.batchId = undefined;
      source.manualOrder = undefined;
      archiveSides(ledger, source);
      ledger.saveTask(source);
      ledger.saveProject({ ...ledger.project(root), lastUsedAt: now });
    }
    ledger.saveTask(task);
    for (const turn of turns.values()) ledger.saveTurn({ turn, plan: { text: "" } });
    for (const entry of entries) ledger.saveEntry(entry);
    db.put("contexts", taskId, "history", taskId);
    if (point) db.put("branches", taskId, point, taskId);
    return ledger.receipt(c, copyOption ? "accepted" : "done");
  });
  if (!copyOption) return receipt;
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
