import type { Entry } from "@olivercode/contracts";
import { toolLabel } from "../task/label.ts";
import { duration } from "../task/text.ts";
import { atBottom, edits, type Tool } from "../task/timeline.ts";
import { type PendingEntry, visibleText } from "./model.ts";
import { t } from "./text.ts";

export function messageLine(text: string) {
  return text
    .slice(0, 512)
    .replace(/^[ \t]*(?:#{1,6}|[-+*])[ \t]+/gm, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export const tailLines = 6;
export const historyLimit = 80;

export function followPosition(
  previous: number | null,
  el: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
) {
  // A scroll event from our last resize can arrive after the worker added rows.
  return previous === el.scrollTop || atBottom(el) ? el.scrollTop : null;
}

export function logEntries(entries: readonly Entry[], pending?: PendingEntry) {
  // An ACP tool update may also emit a file event for every diff it contains.
  const changed = new Map<string, string>();
  return entries.slice(-historyLimit).filter((e) => {
    if (e === pending || e.kind === "plan" || e.kind === "usage" || e.kind === "cursor")
      return false;
    if (e.kind === "message" && e.role === "user" && e === entries[0] && entries.length > 1)
      return false;
    if (e.kind === "tool") {
      for (const diff of e.diffs) changed.set(diff.path, e.turnId);
      // Don't describe the action as started while it's still awaiting permission.
      if (
        pending?.kind === "approval" &&
        pending.turnId === e.turnId &&
        pending.approval.toolCallId === e.toolCallId
      )
        return false;
    }
    return e.kind !== "file" || changed.get(e.path) !== e.turnId;
  });
}

export function writing(e?: Entry) {
  if (e?.kind === "tool" && (e.status === "in_progress" || e.status === "pending"))
    return e.diffs.at(-1);
}

function counts(tool: Tool) {
  let added = 0;
  let removed = 0;
  for (const { additions, deletions } of edits(tool)) {
    // Don't present partial totals as the size of a multi-file change.
    if (additions === undefined || deletions === undefined) return;
    added += additions;
    removed += deletions;
  }
  if (added || removed) return { added, removed };
}

export function stepOf(e: Tool) {
  const [icon, verb] = toolLabel(e);
  const live = !!writing(e);
  const paths = new Set(e.paths);
  for (const diff of e.diffs) paths.add(diff.path);
  const target =
    paths.size > 1
      ? e.toolKind === "search"
        ? t.relatedFiles(paths.size)
        : t.fileCount(paths.size)
      : paths.values().next().value;
  const subject = e.command || target || e.title;
  const action = live ? t.writing : verb;
  const change = counts(e);
  return {
    icon: live ? ("pen" as const) : icon,
    label: subject ? action + (e.toolKind === "web" ? "，" : " ") + visibleText(subject) : action,
    change,
    elapsed:
      !change && e.startedAt !== undefined && e.endedAt !== undefined
        ? duration(e.endedAt - e.startedAt)
        : undefined,
  };
}
