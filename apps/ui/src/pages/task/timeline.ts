import type { AppSettings, Change, Entry, Step, Task, Turn } from "@olivercode/contracts";
import { diffLines } from "diff";
import { responseLabel, stepLabel } from "./label.ts";
import { displayPath, pathKey } from "./path.ts";
import { t } from "./text.ts";

export type Tool = Extract<Entry, { kind: "tool" }>;
export type ApprovalEntry = Extract<Entry, { kind: "approval" }> & { tool?: Tool };
export type ResponseEntry = ApprovalEntry | Extract<Entry, { kind: "question" }>;
export type DisplayEntry = Exclude<Entry, { kind: "approval" }> | ApprovalEntry;
export type Message = Extract<Entry, { kind: "message" }>;
type Base = { key: string; turnId: string; text: string };
export type Row = Base &
  (
    | { kind: "message"; entry: Message; lastId: string; canRewind: boolean }
    | { kind: "tools"; tools: Tool[]; folded: boolean }
    | { kind: "writing"; entry: Tool }
    | { kind: "plan"; taskId: string; steps: Step[]; markdown?: string }
    | { kind: "divider" }
    | { kind: "file"; path: string }
    | { kind: "approval"; entry: ApprovalEntry }
    | { kind: "question"; entry: Extract<Entry, { kind: "question" }> }
    | { kind: "end"; turn: Turn }
  );
const stats = new WeakMap<Tool, Change[]>();
export function edits(tool: Tool): Change[] {
  const old = stats.get(tool);
  if (old) return old;
  const changes = tool.diffs.map(({ path, oldText, newText }): Change => {
    const change: Change = { path, kind: oldText == null ? "added" : "modified", binary: false };
    if ((oldText?.length ?? 0) + newText.length > 200000) return change;
    const lines = diffLines(oldText ?? "", newText, {
      ignoreNewlineAtEof: true,
      timeout: 8,
      maxEditLength: 500,
    });
    if (!lines) return change;
    let additions = 0,
      deletions = 0;
    for (const item of lines) {
      if (item.added) additions += item.count;
      if (item.removed) deletions += item.count;
    }
    return { ...change, additions, deletions };
  });
  stats.set(tool, changes);
  return changes;
}
const writes = new Set(["edit", "move", "delete", "create", "write"]);

function matches(approval: ApprovalEntry, tool: Tool) {
  return (
    !!approval.approval.toolCallId &&
    approval.taskId === tool.taskId &&
    approval.turnId === tool.turnId &&
    approval.approval.toolCallId === tool.toolCallId &&
    approval.approval.status !== "pending"
  );
}

// Adapters can report one operation as a tool, a permission request and a file event.
// Keep independent reads, replies separated by other steps, and changes in other turns.
export function displayEntries(entries: readonly Entry[], workDir = ""): DisplayEntry[] {
  const files = new Set<string>();
  const pending = new Set<string>();
  const key = (turnId: string, value: string) => `${turnId}\0${value}`;
  const fileKey = (turnId: string, path: string) => key(turnId, pathKey(workDir, path));
  for (const e of entries) {
    if (e.kind === "approval" && e.approval.status === "pending" && e.approval.toolCallId)
      pending.add(key(e.turnId, e.approval.toolCallId));
    if (e.kind !== "tool" || e.status === "failed" || e.status === "cancelled") continue;
    for (const diff of e.diffs) files.add(fileKey(e.turnId, diff.path));
    if (writes.has(e.toolKind ?? ""))
      for (const path of e.paths) files.add(fileKey(e.turnId, path));
  }
  const result: DisplayEntry[] = [];
  for (const e of entries) {
    if (e.kind === "usage" || e.kind === "cursor") continue;
    if (e.kind === "file") {
      const id = fileKey(e.turnId, e.path);
      if (files.has(id)) continue;
      files.add(id);
    }
    if (e.kind === "tool" && pending.has(key(e.turnId, e.toolCallId))) continue;
    const prev = result.at(-1);
    if (prev?.kind === "tool" && e.kind === "approval" && matches(e, prev)) {
      result[result.length - 1] = { ...e, tool: prev };
    } else if (prev?.kind === "approval" && !prev.tool && e.kind === "tool" && matches(prev, e)) {
      result[result.length - 1] = { ...prev, tool: e };
    } else result.push(e);
  }
  return result;
}

export function liveChanges(entries: Entry[], turnId: string, workDir = "") {
  const changed = new Map<string, Change>();
  const fallback = (path: string, kind: Change["kind"]) => {
    const key = pathKey(workDir, path);
    if (!changed.has(key)) changed.set(key, { path, kind, binary: false });
  };
  for (const e of entries) {
    if (e.turnId !== turnId) continue;
    if (e.kind === "file") fallback(e.path, "modified");
    if (
      e.kind === "tool" &&
      e.status !== "failed" &&
      e.status !== "pending" &&
      e.status !== "cancelled"
    ) {
      for (const file of edits(e)) changed.set(pathKey(workDir, file.path), file);
      if (writes.has(e.toolKind ?? "")) {
        const kind =
          e.toolKind === "delete"
            ? "deleted"
            : e.toolKind === "move"
              ? "renamed"
              : e.toolKind === "create"
                ? "added"
                : "modified";
        for (const path of e.paths) fallback(path, kind);
      }
    }
  }
  return [...changed.values()];
}

export function counts(tool: Tool) {
  let added = 0;
  let removed = 0;
  for (const { additions, deletions } of edits(tool)) {
    if (additions === undefined || deletions === undefined) return;
    added += additions;
    removed += deletions;
  }
  if (added || removed) return { added, removed };
}

export function proposal(task: Task, entries?: Entry[]) {
  if (task.state !== "completed" || !task.planReady) return;
  const entry = entries?.findLast(
    (e) => e.taskId === task.taskId && e.entryId === task.planReady && e.turnId === task.turnId,
  );
  return entry?.kind === "plan" && !entry.removed && entry.markdown?.trim() ? entry : undefined;
}

// Preserve the answer immediately preceding each change of direction. Include all
// chunks of the selected message, even when it spans several display rows.
function resultMessages(entries: DisplayEntry[]) {
  const selected = new Set<string>();
  let last: Message | undefined;
  let contiguous = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e) continue;
    if (last?.turnId !== e.turnId) last = undefined;
    if (e.kind !== "message") {
      contiguous = false;
      continue;
    }
    if (e.role === "user" || e.role === "steering") {
      last = undefined;
      continue;
    }
    if (e.role !== "assistant") {
      contiguous = false;
      continue;
    }
    if (e.visual || e.appRef) {
      // A published chart is a result even if a later reply explains it.
      selected.add(e.entryId);
      contiguous = false;
      continue;
    }
    if (!last || (e.messageId ? last.messageId === e.messageId : contiguous && !last.messageId)) {
      selected.add(e.entryId);
      last = e;
      contiguous = true;
    } else contiguous = false;
  }
  return selected;
}
const roles = new Set(["thought", "assistant"]);
export function timeline(
  entries: Entry[],
  turns: Turn[],
  mode: AppSettings["toolCalls"],
  inlinePlans = false,
  workDir = "",
): Row[] {
  const rows: Row[] = [];
  const byId = new Map(turns.map((turn) => [turn.turnId, turn]));
  let turnId: string | undefined;
  function finish() {
    const turn = turnId && byId.get(turnId);
    if (turn && turn.state === "completed")
      rows.push({ kind: "end", key: `end-${turn.turnId}`, turnId: turn.turnId, text: "", turn });
  }
  const display = displayEntries(entries, workDir);
  const selected = mode === "result" ? resultMessages(display) : undefined;
  for (const e of display) {
    if (e.turnId !== turnId) {
      finish();
      turnId = e.turnId;
    }
    const prev = rows.at(-1);
    const base = { key: e.entryId, turnId: e.turnId };
    switch (e.kind) {
      case "message": {
        if (e.role === "thought" && !e.text) break;
        if (
          selected &&
          (e.role === "thought" || (e.role === "assistant" && !selected.has(e.entryId)))
        )
          break;
        if (
          roles.has(e.role) &&
          prev?.kind === "message" &&
          !e.visual &&
          !e.appRef &&
          !prev.entry.appRef &&
          !prev.entry.visual &&
          prev.entry.role === e.role &&
          prev.entry.background === e.background &&
          prev.entry.messageId === e.messageId &&
          prev.turnId === e.turnId &&
          !e.attachments?.length &&
          prev.text.length < 20000
        ) {
          prev.text += e.text;
          prev.lastId = e.entryId;
        } else
          rows.push({
            ...base,
            kind: "message",
            entry: e,
            text: e.text,
            lastId: e.entryId,
            canRewind: e.role === "user" && byId.has(e.turnId),
          });
        break;
      }
      case "tool": {
        const success = e.status === "completed";
        if (success && (mode === "result" || mode === "failed")) break;
        const folded = mode === "folded" && success;
        const step = stepLabel(e, workDir);
        const text = step.path
          ? step.label
          : [step.label, ...new Set(e.paths.map((p) => displayPath(workDir, p)))].join("\n");
        if (
          mode === "all" &&
          e.diffs.length &&
          (e.status === "in_progress" || e.status === "cancelled")
        ) {
          rows.push({ ...base, kind: "writing", text, entry: e });
          break;
        }
        if (
          prev?.kind === "tools" &&
          prev.turnId === turnId &&
          prev.tools.length < 40 &&
          prev.folded === folded
        ) {
          prev.tools.push(e);
          prev.text += `\n${text}`;
        } else rows.push({ ...base, kind: "tools", tools: [e], folded, text });
        break;
      }
      case "file":
        if (mode === "all")
          rows.push({ ...base, kind: "file", text: displayPath(workDir, e.path), path: e.path });
        break;
      case "plan":
        if (
          !e.removed &&
          (e.markdown?.trim() ||
            (e.steps.length &&
              mode !== "result" &&
              (inlinePlans || turnId !== turns.at(-1)?.turnId)))
        )
          rows.push({
            ...base,
            kind: "plan",
            taskId: e.taskId,
            steps: e.steps,
            markdown: e.markdown,
            text: e.markdown ?? e.steps.map((s) => s.content).join("\n"),
          });
        break;
      case "approval":
        if (e.approval.status !== "pending")
          rows.push({ ...base, kind: "approval", text: responseLabel(e, workDir).label, entry: e });
        break;
      case "question":
        if (e.question.status !== "pending")
          rows.push({ ...base, kind: "question", text: e.question.message, entry: e });
        break;
      case "divider":
        rows.push({
          ...base,
          kind: "divider",
          text:
            e.divider === "agent_changed"
              ? t.switch(e.agentId, e.permissionReset)
              : e.divider === "session_disconnected"
                ? "已断开 AI 会话，下次发送时重新连接"
                : e.divider === "context_compacted"
                  ? t.compacted
                  : t.cleared,
        });
        break;
    }
  }
  finish();
  return rows;
}
export function locate(rows: Row[], entries: Entry[], entryId: string) {
  const direct = rows.findIndex(
    (row) =>
      row.key === entryId ||
      (row.kind === "approval" && row.entry.tool?.entryId === entryId) ||
      (row.kind === "tools" && row.tools.some((tool) => tool.entryId === entryId)),
  );
  if (direct >= 0) return direct;
  const index = entries.findIndex((e) => e.entryId === entryId);
  if (index < 0) return -1;
  const previous = new Set(entries.slice(0, index).map((e) => e.entryId));
  return rows.findLastIndex((row) => previous.has(row.key));
}
export interface Match {
  row: number;
  occurrence: number;
}
export function searchRows(rows: Row[], value: string) {
  const matches: Match[] = [];
  const needle = value.toLowerCase();
  if (!needle) return matches;
  rows.forEach(({ text }, row) => {
    const content = text.toLowerCase();
    let occurrence = 0;
    for (
      let i = content.indexOf(needle);
      i !== -1;
      i = content.indexOf(needle, i + needle.length)
    ) {
      matches.push({ row, occurrence: occurrence++ });
    }
  });
  return matches;
}
export function safeUrl(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\p{Cc}\p{Cf}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password)
      return url.href;
  } catch {
    return;
  }
}
export function atBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }) {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 3;
}
export { projectPath } from "./path.ts";
