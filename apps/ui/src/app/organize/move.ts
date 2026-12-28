import type { EnginePort, NativeEnginePort, Task } from "@olivercode/contracts";
import { batch, command, restoreBox } from "../commands.ts";
import { byOrder } from "../list.ts";
import type { Motion } from "../ordering.ts";
import type { AppState } from "../store.ts";
import { apply, query } from "../workflows.ts";
import { latestReminder } from "./model.ts";

type State = Pick<AppState, "tasks" | "groups">;
const normal = (t: Task) => !t.sideOf && !t.delegate;
// A create or branch has already succeeded. Failure to set its reminder must
// never be treated as a failed send, which could launch the same work twice.
export async function inheritReminder(engine: EnginePort, groupId: string, added: string[]) {
  const result = await engine.request({ type: "tasks" });
  if (result.type !== "tasks") throw new Error("invalid_response");
  const wakeAt = latestReminder(result.tasks, groupId, added);
  if (!wakeAt) return;
  const newcomers = result.tasks.filter(
    (t) => normal(t) && added.includes(t.taskId) && t.groupId === groupId && t.box === "active",
  );
  const { failed } = await batch(newcomers, (t) =>
    command(engine, {
      type: "set_box",
      taskId: t.taskId,
      box: "snoozed",
      wakeAt,
      expectedRevision: t.sidebarRevision ?? 0,
    }),
  );
  if (failed.length) throw new Error("changed");
}
const ids = (tasks: Iterable<Task>, groupId?: string) =>
  [...tasks]
    .filter((t) => normal(t) && t.groupId === groupId)
    .sort(byOrder)
    .map((t) => t.taskId);
function movedOrder(before: string[], moving: string[], anchor: Motion["anchor"]) {
  const rest = before.filter((id) => !moving.includes(id));
  const at = anchor ? rest.indexOf(anchor.id) + Number(anchor.side === "after") : rest.length;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}
function same(a: string[], b: string[]) {
  if (a.length !== b.length || a.some((id, i) => id !== b[i])) throw new Error("changed");
}
// Restore contiguous runs, not individual indices. Rejected members still
// serve as neighbours, including members the current filter does not show.
export function previousPositions(tasks: Iterable<Task>, accepted: Set<string>) {
  const byGroup = new Map<string | null, Task[]>();
  for (const task of tasks) {
    if (!normal(task)) continue;
    const group = task.groupId ?? null;
    const list = byGroup.get(group) ?? [];
    list.push(task);
    byGroup.set(group, list);
  }
  const moves: Motion[] = [];
  for (const [groupId, list] of byGroup) {
    let run: string[] = [];
    for (const t of list.sort(byOrder)) {
      if (accepted.has(t.taskId)) run.push(t.taskId);
      else if (run.length) {
        moves.push({
          type: "move_tasks",
          taskIds: run,
          groupId,
          anchor: { id: t.taskId, side: "before" },
        });
        run = [];
      }
    }
    if (run.length) moves.push({ type: "move_tasks", taskIds: run, groupId });
  }
  return moves;
}
export async function moveWithUndo(engine: NativeEnginePort, state: State, motion: Motion) {
  const receipt = await apply(engine, motion);
  if (motion.type === "move_group") {
    const before = [...state.groups.values()].sort(byOrder).map((g) => g.groupId);
    const next = before[before.indexOf(motion.groupId) + 1];
    const expected = movedOrder(before, [motion.groupId], motion.anchor);
    return {
      receipt,
      undo: async () => {
        same(
          expected,
          (await query(engine, { type: "groups" })).groups.sort(byOrder).map((g) => g.groupId),
        );
        await apply(engine, { ...motion, anchor: next ? { id: next, side: "before" } : undefined });
      },
    };
  }
  const accepted = new Set(receipt.results?.filter((r) => !r.error).map((r) => r.taskId));
  if (!accepted.size) return { receipt };
  const before = state.tasks;
  const moved = motion.taskIds.filter((id) => accepted.has(id));
  const group = motion.groupId ?? undefined;
  const expected = movedOrder(ids(before.values(), group), moved, motion.anchor);
  const wakeAt = latestReminder(before.values(), motion.groupId, moved);
  const newcomers = moved.flatMap((id) => {
    const t = before.get(id);
    return t && t.groupId !== group && t.box === "active" ? [t] : [];
  });
  const placement = { box: "snoozed", wakeAt } as const;
  const reminders = await batch(wakeAt ? newcomers : [], (t) =>
    command(engine, {
      type: "set_box",
      taskId: t.taskId,
      ...placement,
      expectedRevision: (t.sidebarRevision ?? 0) + 1,
    }),
  );
  return {
    receipt,
    warning: !!reminders.failed.length,
    undo: async () => {
      const { tasks } = await query(engine, { type: "tasks" });
      same(expected, ids(tasks, group));
      const fresh = new Map(tasks.map((t) => [t.taskId, t]));
      for (const old of reminders.done) {
        await restoreBox(
          engine,
          { ...old, sidebarRevision: (old.sidebarRevision ?? 0) + 1 },
          placement,
          fresh.get(old.taskId),
        );
      }
      for (const step of previousPositions(before.values(), accepted)) {
        const r = await apply(engine, step);
        if (r.status !== "done" || r.results?.some((t) => t.error)) throw new Error("changed");
      }
    },
  };
}
