import type { Task } from "@olivercode/contracts";
import { pathKey } from "../settings/operations.ts";

// A full put-back has an engine timestamp that survives reload and copy cleanup.
// Never infer the choice from the batch alone: some peers were put away by hand.
const key = (task: Task) => `olivercode.pick.${task.taskId}`;
const stamp = (task: Task) => JSON.stringify([task.taskId, task.turnId, task.updatedAt]);

export function rememberPick(task: Task, peers: Task[]) {
  if (!task.batchId) return;
  try {
    const at = task.workspace.kind === "copy" ? task.workspace.putBackAt : undefined;
    if (at === undefined || !peers.length) localStorage.removeItem(key(task));
    else localStorage.setItem(key(task), JSON.stringify([at, task.batchId, ...peers.map(stamp)]));
  } catch {
    // The in-memory history still works when browser storage is unavailable.
  }
}

export function pickedPeers(task: Task, tasks: ReadonlyMap<string, Task>) {
  if (!task.batchId || task.workspace.kind !== "copy" || task.workspace.putBackAt === undefined)
    return [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(task)) ?? "null");
    if (!Array.isArray(value) || value[0] !== task.workspace.putBackAt || value[1] !== task.batchId)
      return [];
    const saved = new Set<unknown>(value.slice(2));
    return [...tasks.values()].filter(
      (t) =>
        t.taskId !== task.taskId &&
        !t.sideOf &&
        t.box === "settled" &&
        t.batchId === task.batchId &&
        pathKey(t.projectDir) === pathKey(task.projectDir) &&
        saved.has(stamp(t)),
    );
  } catch {
    return [];
  }
}
