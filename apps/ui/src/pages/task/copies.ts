import type { EnginePort, PutBackFile, Response, Task } from "@olivercode/contracts";
import { completed } from "../../app/batches.ts";
import { command, failure } from "../../app/commands.ts";
import { isBusy, isWaiting } from "../../app/status.ts";
import type { AppState } from "../../app/store.ts";
import { words } from "../../composer/text.ts";
import { copyText as w } from "./text.ts";

export type Preview = Extract<Response, { type: "put_back_preview" }>;
export type Operation = "put" | "pick" | "undo";
export interface Review {
  task: Task;
  action: Operation;
  preview: Preview;
  conflicts: string[];
  selection?: string[];
}
export function selected(
  files: PutBackFile[],
  excluded: ReadonlySet<string>,
  overwrite: ReadonlySet<string>,
) {
  const paths = files
    .filter((f) => !excluded.has(f.change.path) && (!f.conflict || overwrite.has(f.change.path)))
    .map((f) => f.change.path);
  return { paths, overwrite: paths.filter((path) => overwrite.has(path)) };
}
// The engine needs already identical paths to mark a full put-back, but never writes them.
export function writeCount(review: Review, paths: string[]) {
  const included = new Set(paths);
  const changed = new Set(review.conflicts);
  return review.preview.files.filter(
    (f) => included.has(f.change.path) && (!f.same || changed.has(f.change.path)),
  ).length;
}
export function copyError(e: unknown) {
  const code =
    e && typeof e === "object" && "code" in e ? e.code : e instanceof Error ? e.message : e;
  switch (code) {
    case "project_busy":
      return w.busy;
    case "project_missing":
    case "folder_missing":
      return w.folderMissing;
    case "not_a_copy":
    case "invalid_copy":
    case "copy_missing":
    case "copy_removed":
      return w.missing;
    case "task_busy":
      return w.taskBusy;
    case "untrusted_project":
      return w.trust;
    case "recovery_pending":
      return w.recover;
    case "no_space":
      return words.copyReasons.no_space;
    case "too_large":
      return words.copyReasons.too_large;
    case "unsafe_parent":
    case "unsafe_path":
    case "unsupported":
      return w.unsafe;
    case "no_put_back":
    case "invalid_selection":
    case "invalid_transition":
    case "source_changed":
    case "changed":
      return w.changed;
    case "accepted":
      return w.pending;
    case "unsaved_copy":
      return w.unsaved;
    default:
      return failure(e, w.error);
  }
}
// folderMissing is also true when only the separate working directory disappeared.
export function originalMissing(task: Task, projectMissing = false) {
  return (
    projectMissing ||
    (task.folderMissing && !(task.workspace.kind === "copy" && task.workspace.state === "missing"))
  );
}
export function checkTask(state: AppState, expected: Task, action: Operation) {
  const task = state.tasks.get(expected.taskId);
  if (
    state.syncError ||
    !task ||
    expected.workDir !== task.workDir ||
    task.turnId !== expected.turnId ||
    task.box !== expected.box ||
    task.projectDir !== expected.projectDir
  )
    throw new Error("changed");
  const project = state.projects.get(task.projectDir);
  if (originalMissing(task, project?.missing)) throw new Error("folder_missing");
  if (project?.recoveryPending) throw new Error("recovery_pending");
  if (!project?.trusted) throw new Error("untrusted_project");
  if (task.workspace.kind !== "copy" || (action !== "undo" && task.workspace.state !== "ready"))
    throw new Error("copy_missing");
  if (isBusy(task) || isWaiting(task)) throw new Error("task_busy");
  if (
    expected.workspace.kind !== "copy" ||
    task.workspace.putBackAt !== expected.workspace.putBackAt ||
    task.workspace.canUndoPutBack !== expected.workspace.canUndoPutBack ||
    (action === "undo" ? !task.workspace.canUndoPutBack : !completed(task))
  )
    throw new Error("changed");
  return task;
}

// Stop at the first failed receipt. Retrying a partial result must never write files again.
export async function movePeers(
  engine: EnginePort,
  read: () => AppState,
  peers: Task[],
  restore: boolean,
) {
  const moved: Task[] = [];
  const box = restore ? "active" : "settled";
  for (const [i, peer] of peers.entries()) {
    try {
      const state = read();
      const task = state.tasks.get(peer.taskId);
      if (
        !task ||
        state.syncError ||
        task.batchId !== peer.batchId ||
        task.workDir !== peer.workDir ||
        task.turnId !== peer.turnId ||
        task.box !== (restore ? "settled" : "active")
      )
        throw new Error("changed");
      if (!restore && (isBusy(task) || isWaiting(task))) throw new Error("task_busy");
      await command(engine, { type: "set_box", taskId: task.taskId, box });
      moved.push(task);
    } catch (error) {
      return { moved, remaining: peers.slice(i), error: copyError(error) };
    }
  }
  return { moved, remaining: [], error: undefined };
}
