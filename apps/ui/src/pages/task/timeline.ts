import type { AppSettings, Change, Entry, Step, Turn } from "@olivercode/contracts";
import { diffLines } from "diff";
import { t } from "./text.ts";

export type Tool = Extract<Entry, { kind: "tool" }>;
export type Message = Extract<Entry, { kind: "message" }>;
type Base = { key: string; turnId: string; text: string };
export type Row = Base &
  (
    | { kind: "message"; entry: Message; lastId: string }
    | { kind: "tools"; tools: Tool[]; folded: boolean }
    | { kind: "writing"; entry: Tool }
    | { kind: "plan"; steps: Step[]; markdown?: string }
    | { kind: "divider" | "file" }
    | { kind: "approval"; entry: Extract<Entry, { kind: "approval" }> }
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
export function liveChanges(entries: Entry[], turnId: string) {
  const changed = new Map<string, Change>();
  for (const e of entries) {
    if (e.turnId !== turnId) continue;
    if (e.kind === "file" && !changed.has(e.path))
      changed.set(e.path, { path: e.path, kind: "modified", binary: false });
    if (e.kind === "tool" && e.status !== "failed" && e.status !== "pending") {
      for (const file of edits(e)) changed.set(file.path, file);
      if (e.toolKind === "edit" || e.toolKind === "move" || e.toolKind === "delete") {
        for (const path of e.paths)
          if (!changed.has(path))
            changed.set(path, {
              path,
              kind:
                e.toolKind === "delete"
                  ? "deleted"
                  : e.toolKind === "move"
                    ? "renamed"
                    : "modified",
              binary: false,
            });
      }
    }
  }
  return [...changed.values()];
}
const roles = new Set(["thought", "assistant"]);
export function timeline(
  entries: Entry[],
  turns: Turn[],
  mode: AppSettings["toolCalls"],
  inlinePlans = false,
): Row[] {
  const rows: Row[] = [];
  const byId = new Map(turns.map((turn) => [turn.turnId, turn]));
  let turnId: string | undefined;
  function finish() {
    const turn = turnId && byId.get(turnId);
    if (turn && turn.state === "completed")
      rows.push({ kind: "end", key: `end-${turn.turnId}`, turnId: turn.turnId, text: "", turn });
  }
  for (const e of entries) {
    if (e.turnId !== turnId) {
      finish();
      turnId = e.turnId;
    }
    const prev = rows.at(-1);
    const base = { key: e.entryId, turnId: e.turnId };
    switch (e.kind) {
      case "message": {
        if (mode === "result" && e.role === "thought") break;
        if (
          roles.has(e.role) &&
          prev?.kind === "message" &&
          prev.entry.role === e.role &&
          prev.entry.messageId === e.messageId &&
          prev.turnId === e.turnId &&
          !e.attachments?.length &&
          prev.text.length < 20000
        ) {
          prev.text += e.text;
          prev.lastId = e.entryId;
        } else rows.push({ ...base, kind: "message", entry: e, text: e.text, lastId: e.entryId });
        break;
      }
      case "tool": {
        if (mode === "result" || (mode === "failed" && e.status !== "failed")) break;
        const text = Array.from(new Set([e.title, e.command, ...e.paths]))
          .filter(Boolean)
          .join("\n");
        if (
          mode === "all" &&
          e.diffs.length &&
          (e.status === "in_progress" || e.status === "cancelled")
        ) {
          rows.push({ ...base, kind: "writing", text, entry: e });
          break;
        }
        if (prev?.kind === "tools" && prev.turnId === turnId && prev.tools.length < 40) {
          prev.tools.push(e);
          prev.text += `\n${text}`;
        } else rows.push({ ...base, kind: "tools", tools: [e], folded: mode === "folded", text });
        break;
      }
      case "file":
        if (mode === "all") rows.push({ ...base, kind: "file", text: e.path });
        break;
      case "plan":
        if (
          !e.removed &&
          mode !== "result" &&
          (e.markdown || inlinePlans || turnId !== turns.at(-1)?.turnId)
        )
          rows.push({
            ...base,
            kind: "plan",
            steps: e.steps,
            markdown: e.markdown,
            text: e.markdown ?? e.steps.map((s) => s.content).join("\n"),
          });
        break;
      case "approval":
        if (e.approval.status !== "pending")
          rows.push({ ...base, kind: "approval", text: e.approval.title, entry: e });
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
              ? e.agentId
                ? t.switch(e.agentId)
                : t.newAgent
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
// The files panel accepts project-relative paths. The file service still resolves symlinks.
export function projectPath(workDir: string, path: string) {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(workDir);
  const normalize = (s: string) => (windows ? s.replaceAll("\\", "/") : s);
  const base = `${normalize(workDir).replace(/\/+$/, "")}/`;
  let file = normalize(path);
  const key = (s: string) => (windows ? s.toLowerCase() : s);
  if (key(file).startsWith(key(base))) file = file.slice(base.length);
  if (!file || /^(?:\/|\\|[a-z]:)/i.test(file) || file.split(/[\\/]/).includes("..")) return;
  return file;
}
