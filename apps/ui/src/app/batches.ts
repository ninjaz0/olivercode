import type { Task } from "@olivercode/contracts";
import { pathKey } from "../pages/settings/operations.ts";
import { isBusy, isWaiting } from "./status.ts";

export function completed(task: Task) {
  return (
    !task.sideOf &&
    task.delegate?.copy !== false &&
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
  const assisting = new Set<string>();
  for (const task of tasks.values()) {
    if (task.delegate && isBusy(task) && task.state !== "login_required")
      assisting.add(task.delegate.rootTaskId);
    if (!task.batchId || task.delegate || task.sideOf || task.box !== "active") continue;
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
    const finished = members.filter((t) => completed(t) && !assisting.has(t.taskId)).length;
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
      running: members.some(
        (t) => assisting.has(t.taskId) || t.state === "running" || t.state === "queued",
      ),
    });
  }
  return result;
}

// Each pending request keeps its own actions on the board. The header and
// the board's number count only one task (or one batch) for the whole tree.
export function waitingCards(tasks: ReadonlyMap<string, Task>, groups = batches(tasks)) {
  const result: (Task | Batch)[] = [];
  for (const task of tasks.values()) {
    if (task.sideOf || task.box !== "active") continue;
    const batch = !task.delegate && task.batchId && groups.get(task.batchId);
    if (batch) {
      if (batch.waiting && batch.first === task) result.push(batch);
    } else if (isWaiting(task)) result.push(task);
  }
  return result;
}

export function waitingItems(
  tasks: ReadonlyMap<string, Task>,
  groups = batches(tasks),
  cards = waitingCards(tasks, groups),
) {
  const unique = new Map<string | Batch, Task | Batch>();
  for (const card of cards) {
    if ("members" in card) {
      unique.set(card, card);
      continue;
    }
    const id = card.delegate?.rootTaskId ?? card.taskId;
    const root = tasks.get(id);
    const key = (root?.batchId && groups.get(root.batchId)) || id;
    if (!card.delegate || !unique.has(key)) unique.set(key, card);
  }
  return [...unique.values()];
}
