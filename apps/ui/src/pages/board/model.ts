import type { Approval, Entry, Task } from "@olivercode/contracts";
import { isWaiting } from "../../app/status.ts";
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

export function boardGroups(
  tasks: ReadonlyMap<string, Task>,
  selection: readonly string[],
  empty: boolean,
) {
  const active = [...tasks.values()].filter((task) => task.box === "active");
  const ids =
    selection.length || empty
      ? [...new Set(selection)]
      : active.slice(0, 4).map((task) => task.taskId);
  const shown = ids.flatMap((id) => {
    const task = tasks.get(id);
    return task?.box === "active" ? [task] : [];
  });
  const selected = new Set(ids);
  return {
    active,
    shown,
    selected,
    ids,
    hidden: active.filter((task) => !selected.has(task.taskId)),
    waiting: active.filter(isWaiting),
    next: active.filter((task) => task.state === "queued"),
    done: active.filter((task) => task.state === "completed"),
  };
}

// Make direction overrides and invisible delimiters visible without interpreting the text.
const invisible = /[\p{Cc}\p{Cf}]/gu;
export const visibleText = (value: string) =>
  value.replace(invisible, (c) =>
    c === "\n" || c === "\t" || c === "\r" ? c : `\\u{${c.codePointAt(0)?.toString(16)}}`,
  );

export function approvalWarning(a: Approval, cwd: string) {
  if (a.rawInputTruncated) return a.detailsMissing ? `${t.vague}，${t.truncated}` : t.truncated;
  const path = a.paths.some((p) => p.trim()) || a.diffs.some((d) => d.path.trim());
  const kind = a.toolKind?.toLowerCase();
  if (
    a.detailsMissing ||
    !cwd.trim() ||
    (!a.command?.trim() && !path) ||
    (kind === "execute" && !a.command?.trim()) ||
    (kind === "edit" && !a.diffs.length) ||
    ((kind === "delete" || kind === "move") && !path) ||
    a.paths.some((p) => !p.trim()) ||
    a.diffs.some((d) => !d.path.trim())
  )
    return t.vague;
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

export function timeOf(time: number, clock: "12" | "24") {
  const date = new Date(time);
  const hour = date.getHours();
  return (
    (clock === "12" ? hour % 12 || 12 : String(hour).padStart(2, "0")) +
    ":" +
    String(date.getMinutes()).padStart(2, "0") +
    (clock === "12" ? (hour < 12 ? " AM" : " PM") : "")
  );
}

export function age(task: Task, now: number) {
  const running = task.state === "running";
  const seconds = Math.max(
    0,
    Math.floor((now - (running ? (task.startedAt ?? task.createdAt) : task.updatedAt)) / 1000),
  );
  if (running) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  if (seconds < 60) return t.justNow;
  if (seconds < 3600) return t.minutes(Math.floor(seconds / 60));
  if (seconds < 86400) return t.hours(Math.floor(seconds / 3600));
  return new Date(task.updatedAt).toLocaleDateString("zh-CN");
}

export function codeTail(text: string) {
  const lines = text.slice(-4096).split(/\r\n?|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-6).join("\n");
}
