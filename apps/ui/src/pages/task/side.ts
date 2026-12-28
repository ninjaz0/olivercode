import type { AppClient, Task } from "@olivercode/contracts";
import { go } from "../../app/route.ts";
import { draftFor } from "../../composer/draft.ts";
import { t } from "./shared/text.ts";

export function workspaceReady(task: Task) {
  return (
    !task.folderMissing && (task.workspace.kind === "folder" || task.workspace.state === "ready")
  );
}

export function sideDraft(client: AppClient, parentId: string, sideId?: string) {
  return draftFor(client, JSON.stringify([parentId, sideId]), true);
}

export function sideThread(client: AppClient, parent: Task, sides: ReadonlyMap<string, Task>) {
  const selection = draftFor(client, JSON.stringify([parent.taskId]), true);
  const list = [...sides.values()]
    .filter((s) => s.sideOf === parent.taskId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const { sideId } = selection.get();
  const active = sideId === null ? undefined : (list.find((s) => s.taskId === sideId) ?? list[0]);
  const draft = sideDraft(client, parent.taskId, active?.taskId);
  return { selection, list, active, draft };
}

export function closeSide(client: AppClient, parentId: string) {
  const selection = draftFor(client, JSON.stringify([parentId]), true);
  if (selection.get().sideId !== null) return;
  const blank = sideDraft(client, parentId).get();
  if (!blank.text && !blank.parts.length) selection.patch({ sideId: undefined });
}

export function quote(client: AppClient, taskId: string, text: string, label = t.quote) {
  draftFor(client, taskId).add({
    id: crypto.randomUUID(),
    label,
    reference: [label, ...text.split(/\r?\n/).map((line) => `> ${line}`)].join("\n"),
  });
}
export function askAbout(
  client: AppClient,
  task: Task,
  sides: ReadonlyMap<string, Task>,
  text?: string,
) {
  const { draft } = sideThread(client, task, sides);
  if (text) draft.add({ id: crypto.randomUUID(), label: t.quote, reference: text });
  go({ page: "task", taskId: task.taskId, panel: "side" });
  draft.requestFocus();
}
