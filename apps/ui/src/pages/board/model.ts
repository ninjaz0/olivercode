import type { Approval, EnginePort, Entry, Task } from "@olivercode/contracts";
import { batches, waitingCards, waitingItems } from "../../app/batches.ts";
import { isWaiting } from "../../app/status.ts";
import { type Action, once } from "../../composer/model.ts";
import { issue } from "../settings/operations.ts";
import { t } from "./text.ts";

export type PendingEntry = Extract<Entry, { kind: "approval" | "question" }>;
export function pendingEntry(task: Task, entries: readonly Entry[]) {
  if (task.box !== "active" || task.folderMissing || !isWaiting(task)) return;
  return entries.find(
    (e): e is PendingEntry =>
      e.taskId === task.taskId &&
      e.turnId === task.turnId &&
      ((task.state === "awaiting_approval" &&
        e.kind === "approval" &&
        e.approval.status === "pending") ||
        (task.state === "awaiting_answer" &&
          e.kind === "question" &&
          e.question.status === "pending")),
  );
}

// Use the task page's key while a reply is in flight, including across navigation.
// A skipped reply must not be counted as a successful send on this board.
export async function replyOnce(
  engine: EnginePort,
  reply: Extract<Action, { type: "approve" | "answer" }>,
) {
  let sent = false;
  await once(engine, JSON.stringify([reply.taskId, reply.requestId]), async () => {
    await issue(engine, reply);
    sent = true;
  });
  if (!sent) throw new Error("reply_pending");
}

export function boardColumns(count: number, preferred: number) {
  return count === 1 || count === 2 ? count : preferred;
}

export function boardGroups(
  tasks: ReadonlyMap<string, Task>,
  selection: readonly string[],
  arranged: boolean,
) {
  const grouped = batches(tasks);
  const active = [...tasks.values()].filter(
    (task) => !task.delegate && !task.sideOf && task.box === "active",
  );
  const ids =
    selection.length || arranged
      ? [...new Set(selection)]
      : active.slice(0, 4).map((task) => task.taskId);
  const shown = ids.flatMap((id) => {
    const task = tasks.get(id);
    return task?.box === "active" && !task.delegate && !task.sideOf ? [task] : [];
  });
  const selected = new Set(ids);
  const cards = waitingCards(tasks, grouped);
  return {
    active,
    shown,
    selected,
    ids,
    hidden: active.filter((task) => !selected.has(task.taskId)),
    waiting: waitingItems(tasks, grouped, cards),
    cards,
    next: active.filter((task) => task.state === "queued"),
    done: active.filter(
      (task) =>
        task.state === "completed" &&
        !isWaiting(task) &&
        !(task.batchId && grouped.get(task.batchId)?.picking),
    ),
  };
}

// Make direction overrides and invisible delimiters visible without interpreting the text.
const invisible = /[\p{Cc}\p{Cf}]/gu;
export const visibleText = (value: string) =>
  value.replace(invisible, (c) =>
    c === "\n" || c === "\t" || c === "\r" ? c : `\\u{${c.codePointAt(0)?.toString(16)}}`,
  );

export function approvalWarning(a: Approval, cwd: string) {
  const path = a.paths.some((p) => p.trim()) || a.diffs.some((d) => d.path.trim());
  const kind = a.toolKind?.toLowerCase();
  if (
    a.detailsMissing ||
    !cwd.trim() ||
    (a.command !== undefined && !a.command.trim()) ||
    (!a.command?.trim() && !path) ||
    (kind === "execute" && !a.command?.trim()) ||
    (kind === "edit" && !a.diffs.length) ||
    ((kind === "delete" || kind === "move") && !path) ||
    a.paths.some((p) => !p.trim()) ||
    a.diffs.some((d) => !d.path.trim())
  )
    return a.rawInputTruncated ? `${t.vague}，${t.truncated}` : t.vague;
  if (a.rawInputTruncated) return t.truncated;
  const values = [
    cwd,
    a.title,
    a.command,
    a.toolKind,
    a.rawInput,
    ...a.paths,
    ...a.diffs.flatMap((d) => [d.path, d.oldText, d.newText]),
  ];
  return values.some((v) => v && visibleText(v) !== v) ? t.unusual : undefined;
}

export function approvalSummary(a: Approval, cwd: string) {
  const warning = approvalWarning(a, cwd);
  const paths = [...new Set([...a.paths, ...a.diffs.map((d) => d.path)])];
  return { paths, warning, command: !paths.length || warning ? a.command : undefined };
}

export function singleOption(approval: Approval, kind: "allow_once" | "reject_once") {
  const options = approval.options.filter((o) => o.kind === kind);
  const option = options[0];
  if (
    option &&
    options.length === 1 &&
    approval.options.filter((o) => o.optionId === option.optionId).length === 1
  )
    return option;
}
