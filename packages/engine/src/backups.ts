import type { Command, Receipt, SnapshotProgress, Task, Turn } from "@olivercode/contracts";
import type { Snapshots } from "@olivercode/snapshots";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";

type Skip = Extract<Command, { type: "skip_backup" }>;
type Reason = NonNullable<Turn["backupSkipped"]>;
const retryAfter = 30 * 60_000;

// Only an initial scan can be cancelled independently of the task. A late
// snapshot must not become an undo point once the agent can touch the folder.
export class Backups {
  private readonly ledger: Ledger;
  private readonly limit: () => number;
  private readonly timeout: number;
  private readonly pending = new Map<string, (command: Skip) => Receipt>();
  // Being able to undo is a promise, so giving up without being asked is a last resort.
  // Someone who does not want to wait can skip at any moment.
  constructor(ledger: Ledger, limit: () => number, timeout = 10 * 60_000) {
    this.ledger = ledger;
    this.limit = limit;
    this.timeout = timeout;
  }
  skip(command: Skip) {
    const cancel = this.pending.get(command.taskId);
    if (!cancel) throw new Error("backup_not_running");
    return cancel(command);
  }
  async run(task: Task, open: () => Promise<Snapshots>, stop: AbortSignal) {
    stop.throwIfAborted();
    const { taskId, turnId } = task;
    const { ledger } = this;
    const { db } = ledger;
    const key = pathKey(task.workDir);
    const maxBytes = this.limit();
    const previous = db.get("backupMisses", key);
    const now = Date.now();
    const misses =
      previous &&
      previous.maxBytes === maxBytes &&
      previous.at <= now &&
      now - previous.at < retryAfter
        ? previous.count
        : 0;
    let visible: SnapshotProgress | undefined;
    const hideProgress = () => {
      if (!visible) return;
      db.publish({
        type: "snapshot_progress",
        taskId,
        turnId,
        progress: { ...visible, done: true },
      });
      visible = undefined;
    };
    const omit = (reason: Reason, skipped: Turn["skipped"] = []) => {
      const current = ledger.task(taskId);
      const row = ledger.turn(taskId, turnId);
      hideProgress();
      current.backingUp = undefined;
      current.backupSkipped = reason;
      row.turn.noBackup = true;
      row.turn.backupSkipped = reason;
      row.turn.skipped = skipped;
      if (reason === "user") db.remove("backupMisses", key);
      else if (reason !== "repeated")
        db.put("backupMisses", key, { count: misses + 1, at: Date.now(), maxBytes });
      ledger.saveTask(current);
      ledger.saveTurn(row);
    };
    if (misses >= 2) {
      db.transaction(() => omit("repeated"));
      return;
    }
    const cancel = new AbortController();
    const signal = AbortSignal.any([cancel.signal, stop]);
    const skipped = Promise.withResolvers<"timeout" | undefined>();
    const interrupt = () => {
      this.pending.delete(taskId);
      skipped.resolve(undefined);
      cancel.abort();
    };
    stop.addEventListener("abort", interrupt, { once: true });
    this.pending.set(taskId, (command) => {
      if (stop.aborted || !ledger.task(taskId).backingUp) throw new Error("backup_not_running");
      const receipt = db.transaction(() => {
        omit("user");
        return ledger.receipt(command, "done");
      });
      interrupt();
      return receipt;
    });
    const timer = setTimeout(() => skipped.resolve("timeout"), this.timeout);
    try {
      db.transaction(() => {
        // Count only consecutive incomplete scans, never a stopped/crashed scan.
        if (previous) db.remove("backupMisses", key);
        ledger.saveTask({ ...ledger.task(taskId), backingUp: true });
      });
      // Deliver the backingUp event before opening a store for a cancelled scan.
      await Promise.resolve();
      if (signal.aborted) return;
      const progress = ledger.progress(taskId, turnId);
      const take = async () => {
        const store = await open();
        signal.throwIfAborted();
        const snapshot = await store.take({
          phase: "before",
          signal,
          onProgress: (p) => {
            if (signal.aborted) return;
            visible = p.done ? undefined : p;
            progress(p);
          },
        });
        return { store, snapshot };
      };
      const result = await Promise.race([take(), skipped.promise]);
      if (!result || signal.aborted) return;
      if (result === "timeout") {
        db.transaction(() => omit("timeout"));
        cancel.abort();
        return;
      }
      const { store, snapshot } = result;
      if (!snapshot.files.length && snapshot.skipped.some((s) => s.reason === "too_large")) {
        db.transaction(() => omit("too_large", snapshot.skipped));
        return;
      }
      db.transaction(() => {
        const row = ledger.turn(taskId, turnId);
        row.turn.before = snapshot.id;
        row.turn.backedUpAt = Date.now();
        row.turn.skipped = snapshot.skipped;
        ledger.saveTask({ ...ledger.task(taskId), backingUp: undefined });
        ledger.saveTurn(row);
      });
      return store;
    } finally {
      clearTimeout(timer);
      stop.removeEventListener("abort", interrupt);
      this.pending.delete(taskId);
      if (visible) db.transaction(hideProgress);
    }
  }
}
