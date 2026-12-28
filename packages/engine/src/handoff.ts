import {
  type Attachment,
  contextInfo,
  type Entry,
  type Task,
  type Turn,
} from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import type { TurnRecord } from "./store.ts";

export function inspectContext(ledger: Ledger, id: string, offset?: number, entryId?: string) {
  const task = ledger.task(id);
  const rows = ledger.db.all("turns", id);
  const last = rows.findLast((r) => r.turn.sessionId === task.sessionId && r.plan.omitted);
  return contextInfo(
    ledger.db.all("entries", id),
    rows.map((r) => r.turn),
    task.sessionId ? last?.plan.omitted : undefined,
    offset,
    entryId,
    task.sessionId ?? null,
  );
}

export function portable(ledger: Ledger, task: Task, text: string, attachments?: Attachment[]) {
  const all = ledger.db.all("entries", task.taskId);
  const floor = all.findLastIndex((e) => e.kind === "divider" && e.divider === "context_cleared");
  const visible = all.slice(floor + 1);
  const ids = new Set(visible.map((e) => e.turnId));
  const rows = ledger.db
    .all("turns", task.taskId)
    .filter((r) => ids.has(r.turn.turnId) && !r.turn.undone && !r.turn.undonePaths.length);
  return handoff(visible, rows, text, attachments, ledger.handoffChars?.());
}

function safeTail(value: string, max: number) {
  return value.slice(Math.max(0, value.length - max)).replace(/^[\udc00-\udfff]/, "");
}
function head(value: string, max: number) {
  return value.slice(0, max).replace(/[\ud800-\udbff]$/, "");
}
export function budget(turn: Turn | undefined, text: string, attachments: Attachment[] = []) {
  const window = turn?.usage?.size || 128000;
  // Leave space for a reply, file mentions and image blocks. Never shorten the new request.
  const input =
    Buffer.byteLength(text) +
    attachments.reduce(
      (n, a) =>
        n +
        (a.type === "image" ? Math.ceil(a.data.length * 0.75) : Buffer.byteLength(a.path) + 256),
      0,
    );
  return Math.max(0, Math.floor((window - Math.min(4000, Math.ceil(window / 2)) - input) / 3));
}
export function handoff(
  visible: Entry[],
  rows: TurnRecord[],
  text: string,
  attachments?: Attachment[],
  handoffChars = 12000,
) {
  const kept = new Set(rows.map((r) => r.turn.turnId));
  const recent = new Set(rows.slice(-5).map((r) => r.turn.turnId));
  const entries = visible.filter((e) => kept.has(e.turnId));
  const messages = entries.flatMap<{ who: string; text: string; turnId: string; entryId: string }>(
    (e) => {
      if (e.kind === "message" && e.role !== "thought") return [{ ...e, who: e.role as string }];
      if (e.kind === "plan" && e.markdown && !e.removed)
        return [{ ...e, text: e.markdown, who: "方案" }];
      return [];
    },
  );
  if (!messages.length) return { text, omitted: [] };
  const first = messages.find((m) => m.who === "user");
  const files = [...new Set(rows.flatMap((r) => r.changes?.map((c) => c.path) ?? []))]
    .slice(-80)
    .join("、");
  const latest = rows.at(-1)?.turn;
  const step =
    latest?.steps?.find((s) => s.status === "in_progress") ??
    latest?.steps?.findLast((s) => s.status === "completed");
  // Shorten bulky tool output first. Never move arguments, raw output, diffs or reasoning.
  const commands = entries
    .flatMap((e) => {
      if (e.kind !== "tool" || !e.command || !recent.has(e.turnId)) return [];
      const program = /^\s*([\w.-]{1,80})(?:\s|$)/.exec(e.command)?.[1];
      return [`${program ?? "命令"} ${e.status}`];
    })
    .slice(-4);
  const available = budget(rows.findLast((r) => r.turn.usage)?.turn, text, attachments);
  const omitted = new Set(messages.map((m) => m.entryId));
  const intro = "以下是历史记录，仅供参考。请以当前文件和本次请求为准。";
  const end = "历史记录结束。本次请求";
  // The setting counts only history. Leave room for the wrappers and the new
  // request even in a tiny window. A slash command must stay at the start.
  const limit = Math.min(handoffChars, available - intro.length - end.length - 3);
  if (limit <= 0 || /^\s*\//.test(text)) return { text, omitted: [...omitted] };
  const saved = head(first?.text ?? "", Math.min(1800, Math.floor(limit / 3)));
  if (first && saved === first.text) omitted.delete(first.entryId);
  const facts = head(
    [
      `改过的文件 ${safeTail(files, 1600)}`,
      `上次进度 ${latest?.state ?? ""} ${head(step?.content ?? "", 400)}`,
      ...commands,
    ].join("\n"),
    Math.floor(limit / 4),
  );
  const start = head([`最早的要求 ${saved}`, facts].join("\n"), limit);
  let left = limit - start.length - 1;
  const lines: string[] = [];
  for (let i = messages.length - 1; i >= 0 && left > 0; i--) {
    const m = messages[i];
    if (!m || m === first) continue;
    const line = `${m.who} ${m.text}`;
    if (line.length > left && !recent.has(m.turnId)) break;
    const part = safeTail(line, left);
    if (part === line) omitted.delete(m.entryId);
    lines.push(part);
    left -= part.length + 1;
  }
  return { text: [intro, start, ...lines.reverse(), end, text].join("\n"), omitted: [...omitted] };
}
