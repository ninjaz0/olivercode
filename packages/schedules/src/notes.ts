import type { EnginePort, Entry, Task } from "@olivercode/contracts";
import type { Active, RecordData } from "./storage.ts";

// Bound input before removing presentation markup. Neither the raw answer nor
// Markdown links or control characters should become part of the schedule file.
export function sentence(source: string) {
  const plain = source
    .slice(0, 4096)
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^[ \t]*```[^\n]*$/gm, "")
    .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g, "$1")
    .replace(/<\/?[A-Za-z][^>\n]*>/g, "")
    .replace(/(?:\*\*|__|~~|`+)|(?<!\w)[_*]|[_*](?!\w)/g, "")
    .replace(/[\p{Bidi_Control}\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const first = plain.match(/^.*?(?:[。！？!?]+|\.(?=\s|$)|$)/u)?.[0] ?? "";
  return Array.from(first).slice(0, 120).join("").toWellFormed() || undefined;
}

// Mirror contiguous assistant messages in the conversation. Only keep the
// beginning of the last answer and a stable anchor in this particular turn.
export class RunText {
  turnId = "";
  entryId?: string;
  answer = "";
  private writing = false;
  private messageId?: string;

  append(entry: Entry) {
    if (entry.turnId !== this.turnId) {
      this.turnId = entry.turnId;
      this.entryId = undefined;
      this.answer = "";
      this.writing = false;
    }
    if (entry.kind !== "message" || entry.role !== "assistant") {
      if (entry.kind === "message" && entry.role === "user") this.entryId ??= entry.entryId;
      this.writing = false;
      return;
    }
    if (!this.writing || this.messageId !== entry.messageId) this.answer = "";
    this.entryId ??= entry.entryId;
    this.writing = true;
    this.messageId = entry.messageId;
    if (this.answer.length < 4096) this.answer += entry.text.slice(0, 4096 - this.answer.length);
  }
}

export async function annotate(
  engine: EnginePort,
  data: RecordData,
  active: Active,
  task: Task | undefined,
  captured?: RunText,
) {
  if (!task || data.active?.pending || (active.turnId && active.turnId !== task.turnId))
    return data;
  const run = data.runs.find((r) => r.runId === active.runId);
  if (!run || run.taskId !== task.taskId) return data;
  let text = captured?.turnId === task.turnId ? captured : undefined;
  // Near a restart the transaction can predate our event subscription. Only
  // fetch a conversation in that case, never per chunk or for a history list.
  if (
    !text &&
    run.state !== "running" &&
    (!run.entryId || (run.state === "done" && !task.nothingToReport))
  ) {
    try {
      const result = await engine.request({ type: "conversation", taskId: task.taskId });
      if (result.type === "conversation") {
        text = new RunText();
        for (const entry of result.entries) if (entry.turnId === task.turnId) text.append(entry);
      }
    } catch {
      // Losing a conversation must never lose its outcome or reissue the command.
    }
  }
  const entryId = run.entryId ?? text?.entryId;
  const note =
    run.state === "waiting"
      ? sentence(task.pending ?? "")
      : run.state === "done"
        ? task.nothingToReport
          ? "没什么事"
          : sentence(text?.answer ?? "")
        : undefined;
  if (entryId === run.entryId && note === run.note) return data;
  const runs = data.runs.map((r) => (r === run ? { ...run, entryId, note } : r));
  return { ...data, runs, schedule: { ...data.schedule, lastRun: runs[0] } };
}
