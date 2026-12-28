import type { EngineCommand, Task } from "@olivercode/contracts";
import { busyParents } from "./delegates.ts";
import type { Ledger } from "./ledger.ts";

type Move = Extract<EngineCommand, { type: "move_tasks" | "move_group" }>;

export function byOrder(a: { manualOrder?: number }, b: { manualOrder?: number }) {
  return (a.manualOrder ?? Infinity) - (b.manualOrder ?? Infinity);
}
function position(ids: string[], anchor: Move["anchor"]) {
  if (!anchor) return ids.length;
  const i = ids.indexOf(anchor.id);
  return i < 0 ? -1 : i + Number(anchor.side === "after");
}

// Neighbours are resolved against the committed list, never a stale array
// supplied by a window. Unranked rows keep their insertion order at the end.
export function reorder(ledger: Ledger, changing: Set<string>, command: Move) {
  const { db } = ledger;
  return db.transaction(() => {
    if (command.type === "move_group") {
      const group = db.get("groups", command.groupId);
      if (!group) throw new Error("unknown_group");
      const others = db
        .all("groups")
        .filter((g) => g.groupId !== group.groupId)
        .sort(byOrder);
      const at = position(
        others.map((g) => g.groupId),
        command.anchor,
      );
      if (at < 0) throw new Error("stale_anchor");
      others.splice(at, 0, group);
      others.forEach((g, manualOrder) => {
        if (g.manualOrder === manualOrder) return;
        g.manualOrder = manualOrder;
        db.put("groups", g.groupId, g);
        db.publish({ type: "group", group: g });
      });
      return ledger.receipt(command, "done");
    }
    const groupId = command.groupId ?? undefined;
    const selected = new Set(command.taskIds);
    const all = db.all("tasks");
    const parents = busyParents(all, changing);
    const byId = new Map(all.map((t) => [t.taskId, t]));
    const anchor = command.anchor && byId.get(command.anchor.id);
    const stale =
      command.anchor &&
      (!anchor ||
        anchor.sideOf ||
        anchor.delegate ||
        anchor.groupId !== groupId ||
        selected.has(anchor.taskId));
    const invalid =
      groupId && !db.get("groups", groupId) ? "unknown_group" : stale ? "stale_anchor" : undefined;
    const moved: Task[] = [];
    const results = command.taskIds.map((taskId) => {
      const task = byId.get(taskId);
      if (!task) return { taskId, error: "not_found" };
      if (task.sideOf || task.delegate) return { taskId, error: "unsupported" };
      if (changing.has(taskId) || parents.has(taskId)) return { taskId, error: "task_busy" };
      if (invalid) return { taskId, error: invalid };
      moved.push(task);
      return { taskId };
    });
    if (moved.length) {
      // Refused rows that already belonged here must retain their positions.
      const accepted = new Set(moved.map((t) => t.taskId));
      const dest = all
        .filter((t) => !t.sideOf && !t.delegate && t.groupId === groupId && !accepted.has(t.taskId))
        .sort(byOrder);
      dest.splice(
        position(
          dest.map((t) => t.taskId),
          command.anchor,
        ),
        0,
        ...moved,
      );
      dest.forEach((task, manualOrder) => {
        if (task.groupId === groupId && task.manualOrder === manualOrder) return;
        ledger.saveTask({ ...task, groupId, manualOrder }, task.updatedAt);
      });
    }
    return ledger.receipt(command, moved.length ? "done" : "failed", { results });
  });
}
