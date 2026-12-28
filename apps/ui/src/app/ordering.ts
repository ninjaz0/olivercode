import type { ListItem } from "./list.ts";
import type { Operation } from "./workflows.ts";
export type Motion = Extract<Operation, { type: "move_tasks" | "move_group" }>;
export type Target = { taskId?: string; groupId: string | null };
type Side = "before" | "after";
export function destination(row: ListItem): Target | undefined {
  if ("taskId" in row)
    return row.box === "active" ? { taskId: row.taskId, groupId: row.groupId ?? null } : undefined;
  if (row.groupId !== undefined && !row.section) return { groupId: row.groupId };
}

export function selectionFor(
  rows: ListItem[],
  selection: ReadonlySet<string>,
  source: Target,
): Motion | undefined {
  if (!source.taskId)
    return source.groupId ? { type: "move_group", groupId: source.groupId } : undefined;
  const taskIds = selection.has(source.taskId)
    ? rows.flatMap((t) =>
        "taskId" in t && t.box === "active" && selection.has(t.taskId) ? [t.taskId] : [],
      )
    : [source.taskId];
  return { type: "move_tasks", taskIds, groupId: source.groupId };
}
export function drop(source: Motion, target: Target, side: Side): Motion | undefined {
  if (source.type === "move_group") {
    if (target.taskId || !target.groupId || target.groupId === source.groupId) return;
    return { ...source, anchor: { id: target.groupId, side } };
  }
  if (target.taskId && source.taskIds.includes(target.taskId)) return;
  return {
    ...source,
    groupId: target.groupId,
    anchor: target.taskId ? { id: target.taskId, side } : undefined,
  };
}

export function nudge(rows: ListItem[], source: Motion, side: Side): Motion | undefined {
  const up = side === "before";
  const collapsed = new Map<string, Target>();
  const targets = rows.flatMap((row, i) => {
    if ("batch" in row && row.batch && rows[i + 1] !== row.batch.first) {
      // Step past a collapsed batch as a unit. An expanded one has its own task rows.
      const { first, members } = row.batch;
      const last = destination(members.at(-1) ?? first);
      if (last) collapsed.set(first.taskId, last);
      return destination(first) ?? [];
    }
    return destination(row) ?? [];
  });
  const heads = targets.filter((t) => !t.taskId);
  if (source.type === "move_group") {
    const index = heads.findIndex((t) => t.groupId === source.groupId);
    const neighbour = heads[index + (up ? -1 : 1)];
    return index >= 0 && neighbour ? drop(source, neighbour, side) : undefined;
  }
  const items = targets.filter((t) => t.taskId);
  const edge = up ? source.taskIds[0] : source.taskIds.at(-1);
  const index = items.findIndex((t) => t.taskId === edge);
  const here = items[index];
  if (!here) return;
  const neighbour = items[index + (up ? -1 : 1)];
  if (neighbour?.groupId === here.groupId) {
    const end = !up && neighbour.taskId && collapsed.get(neighbour.taskId);
    return drop(source, end || neighbour, side);
  }
  const next = heads[heads.findIndex((t) => t.groupId === here.groupId) + (up ? -1 : 1)];
  if (!next) return;
  // Crossing a heading goes to the adjoining edge, including an empty group.
  const first = up ? undefined : items.find((t) => t.groupId === next.groupId);
  return drop(source, first ?? next, "before");
}
