import { randomUUID } from "node:crypto";
import type { Command } from "@olivercode/contracts";
import type { SnapshotRange } from "@olivercode/snapshots";
import { resetSession } from "./context.ts";
import { releaseAnswer } from "./drafts.ts";
import { type Ledger, requireValue } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import { active } from "./state.ts";
import type { TurnRecord } from "./store.ts";
export type Rewind = Extract<Command, { type: "rewind" }>;

export function selection(ledger: Ledger, c: Rewind) {
  const task = ledger.task(c.taskId);
  if (active(task.state) || task.state === "queued") throw new Error("task_busy");
  const all = ledger.db.all("entries", task.taskId);
  const index = all.findIndex(
    (e) => e.entryId === c.entryId && e.kind === "message" && e.role === "user",
  );
  const start = requireValue(all[index], "unknown_message");
  const rows = ledger.db.all("turns", task.taskId);
  const offset = rows.findIndex((row) => row.turn.turnId === start.turnId);
  if (offset < 0) throw new Error("unknown_message");
  return { task, entries: all.slice(index), turns: rows.slice(offset), last: rows[offset - 1] };
}

export function range(rows: TurnRecord[], strict: boolean): SnapshotRange[] {
  const result: SnapshotRange[] = [];
  for (const { turn } of rows) {
    if (turn.undone) continue;
    if (turn.noBackup) throw new Error("snapshots_unavailable");
    if (turn.before && turn.after)
      result.push({ before: turn.before, after: turn.after, undonePaths: turn.undonePaths });
    else if (strict && (turn.before || turn.after || turn.sessionId))
      throw new Error("snapshots_unavailable");
  }
  return result;
}

export function truncate(ledger: Ledger, c: Rewind) {
  const { db } = ledger;
  const { task, entries, turns, last } = selection(ledger, c);
  for (const entry of entries) {
    if (entry.kind === "question") releaseAnswer(db, entry.taskId, entry.entryId);
    if (entry.kind === "message" && entry.appRef) db.remove("appPages", entry.appRef);
    db.remove("entries", entry.entryId);
  }
  for (const row of turns) db.remove("turns", row.turn.turnId);
  db.publish({
    type: "entries_removed",
    taskId: c.taskId,
    entryIds: entries.map((e) => e.entryId),
  });
  resetSession(ledger, task, "history");
  task.turnId = last?.turn.turnId ?? randomUUID();
  task.state = last?.turn.state ?? "stopped";
  task.startedAt = last?.turn.startedAt;
  task.endedAt = last?.turn.endedAt;
  task.reason = last?.turn.reason;
  task.progress = undefined;
  task.summary = last?.summary;
  task.backupSkipped = last?.turn.backupSkipped;
  task.nothingToReport = last?.turn.nothingToReport;
  task.pending = undefined;
  task.pendingUnclear = undefined;
  task.backingUp = undefined;
  task.unread = false;
  ledger.saveTask(task);
  return ledger.receipt(c, "done");
}

// Called only once the file journal has disappeared. If shutdown falls
// between unlink and COMMIT the same transaction runs at startup.
export function finishRewind(ledger: Ledger, root: string) {
  const { db } = ledger;
  const key = pathKey(root);
  const marker = db.get("rewinds", key);
  if (!marker) return;
  const c = requireValue(db.get("commands", marker.commandId)).command;
  if (c.type !== "rewind") throw new Error("invalid_recovery");
  db.remove("rewinds", key);
  return marker.direction === "finish" ? truncate(ledger, c) : ledger.receipt(c, "interrupted");
}
