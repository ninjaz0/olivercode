import type { Task } from "@olivercode/contracts";
import { pathKey } from "../pages/settings/operations.ts";
import { isWaiting } from "./status.ts";

export function completed(task: Task) {
  return (
    task.state === "completed" &&
    !task.planReady &&
    !task.folderMissing &&
    task.workspace.kind === "copy" &&
    task.workspace.state === "ready"
  );
}

export interface Batch {
  id: string;
  first: Task;
  members: Task[];
  finished: number;
  picking: boolean;
  waiting: boolean;
  running: boolean;
}

// A partial launch or a settled alternative can leave just one ordinary task.
export function batches(tasks: ReadonlyMap<string, Task>) {
  const groups = new Map<string, Task[]>();
  for (const task of tasks.values()) {
    if (!task.batchId || task.sideOf || task.box !== "active") continue;
    const group = groups.get(task.batchId);
    if (group) group.push(task);
    else groups.set(task.batchId, [task]);
  }
  const result = new Map<string, Batch>();
  for (const [id, members] of groups) {
    const first = members[0];
    if (
      !first ||
      members.length < 2 ||
      members.some((t) => pathKey(t.projectDir) !== pathKey(first.projectDir))
    )
      continue;
    const finished = members.filter(completed).length;
    const picking =
      finished === members.length &&
      !members.some((t) => t.workspace.kind === "copy" && t.workspace.putBackAt !== undefined);
    result.set(id, {
      id,
      first,
      members,
      finished,
      picking,
      waiting: picking || members.some(isWaiting),
      running: members.some((t) => t.state === "running" || t.state === "queued"),
    });
  }
  return result;
}

export function waitingItems(tasks: ReadonlyMap<string, Task>, groups = batches(tasks)) {
  const result: (Task | Batch)[] = [];
  for (const task of tasks.values()) {
    if (task.box !== "active") continue;
    const batch = task.batchId && groups.get(task.batchId);
    if (batch) {
      if (batch.waiting && batch.first === task) result.push(batch);
    } else if (isWaiting(task)) result.push(task);
  }
  return result;
}
