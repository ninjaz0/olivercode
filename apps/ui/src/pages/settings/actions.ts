import type { ProjectAction } from "@olivercode/contracts";

// A dialog can stay open while another window saves the same project's actions.
// Merge unrelated edits but never overwrite a change to the action being edited.
export function applyAction(
  actions: readonly ProjectAction[],
  previous: ProjectAction | undefined,
  next: ProjectAction | undefined,
) {
  if (!previous) {
    if (!next || actions.length >= 50 || actions.some((a) => a.actionId === next.actionId)) return;
    return [...actions, next];
  }
  const index = actions.findIndex((a) => a.actionId === previous.actionId);
  const current = actions[index];
  if (
    !current ||
    current.name !== previous.name ||
    current.command !== previous.command ||
    current.icon !== previous.icon ||
    current.previewUrl !== previous.previewUrl ||
    current.stopOnSettle !== previous.stopOnSettle ||
    current.source?.file !== previous.source?.file ||
    current.source?.key !== previous.source?.key ||
    current.openPreview !== previous.openPreview
  )
    return;
  if (next && next.actionId !== previous.actionId) return;
  return next ? actions.with(index, next) : actions.filter((a) => a.actionId !== previous.actionId);
}
