import type { Entry } from "@olivercode/contracts";
import { stepLabel } from "../task/label.ts";
import { duration } from "../task/text.ts";
import {
  atBottom,
  counts,
  type DisplayEntry,
  displayEntries,
  type Tool,
} from "../task/timeline.ts";
import type { PendingEntry } from "./model.ts";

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

export function logEntries(entries: readonly Entry[], pending?: PendingEntry, workDir = "") {
  return displayEntries(entries.slice(-historyLimit), workDir).filter((e) => {
    if (e === pending || e.kind === "plan") return false;
    if (e.kind === "message" && e.role === "user" && e === entries[0] && entries.length > 1)
      return false;
    return !(
      e.kind === "tool" &&
      pending?.kind === "approval" &&
      pending.turnId === e.turnId &&
      pending.approval.toolCallId === e.toolCallId
    );
  });
}

export function writing(e?: DisplayEntry) {
  const tool = e?.kind === "approval" ? e.tool : e;
  if (tool?.kind === "tool" && (tool.status === "in_progress" || tool.status === "pending"))
    return tool.diffs.at(-1);
}

export function stepOf(e: Tool, workDir = "") {
  const change = counts(e);
  return {
    ...stepLabel(e, workDir),
    change,
    elapsed:
      !change && e.startedAt !== undefined && e.endedAt !== undefined
        ? duration(e.endedAt - e.startedAt)
        : undefined,
  };
}
