import { type AppSettings, type Entry, type Task, taskTitles } from "@olivercode/contracts";
import { prose } from "./ReadAloudText.ts";
import { t } from "./text.ts";

export type Announce = AppSettings["screenReader"];
export const stateOf = (task: Task) =>
  task.state === "completed" && task.planReady ? "plan" : task.state;

function brief(text: string) {
  const plain = prose(text.slice(0, 800)).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ");
  return plain.length > 96 ? `${plain.slice(0, 96)}…` : plain;
}
export type Notice = { id: string; text: string; priority: number };
export function notices(task: Task, entries: Entry[] | undefined, mode: Announce): Notice[] {
  if (mode === "off") return [];
  const state = stateOf(task);
  const current: Entry[] = [];
  for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {
    const e = entries?.[i];
    if (!e || e.turnId !== task.turnId || e.taskId !== task.taskId) break;
    if (e.kind !== "usage" && e.kind !== "cursor") current.push(e);
  }
  const request = current.find(
    (e) =>
      (e.kind === "approval" && e.approval.status === "pending") ||
      (e.kind === "question" && e.question.status === "pending"),
  );
  const status = {
    id: `state/${state}/${request?.entryId ?? task.pending ?? ""}`,
    text: taskTitles[state],
    priority: state === "running" ? 1 : 3,
  };
  const out: Notice[] = [status];
  if (state !== "running" || mode === "status" || task.recording) return out;
  // Only a later visible operation or another answer proves this is not the final reply.
  let boundary = false;
  for (let i = 0; i < current.length; i++) {
    const e = current[i];
    if (
      e?.kind === "tool" ||
      e?.kind === "plan" ||
      e?.kind === "question" ||
      e?.kind === "approval"
    )
      boundary = true;
    if (e?.kind !== "message" || e.role !== "assistant") continue;
    let text = e.text.slice(0, 800);
    let start = e.entryId;
    while (i + 1 < current.length) {
      const prior = current[i + 1];
      if (
        prior?.kind !== "message" ||
        prior.role !== "assistant" ||
        prior.messageId !== e.messageId
      )
        break;
      text = (prior.text.slice(0, 800) + text).slice(0, 800);
      start = prior.entryId;
      i++;
    }
    if (boundary) {
      out.push({ id: `message/${start}`, text: brief(text), priority: 2 });
      break;
    }
    boundary = true;
  }
  if (mode === "steps") {
    const step = current.find(
      (e) => e.kind === "tool" && (e.status === "pending" || e.status === "in_progress"),
    );
    if (step?.kind === "tool")
      out.push({
        id: `tool/${step.entryId}`,
        text: brief(step.title) || t.workingStep,
        priority: 0,
      });
    else if (task.progress) {
      const { current, label } = task.progress;
      out.push({
        id: `step/${current}/${label}`,
        text: t.activeStep(current, brief(label)),
        priority: 0,
      });
    }
  }
  return out;
}

export class Announcements {
  private state = new Map<
    string,
    { turn: string; last: string; seen: Set<string>; waiting?: boolean }
  >();
  take(task: Task, entries: Entry[] | undefined, mode: Announce) {
    const old = this.state.get(task.taskId);
    const s =
      old?.turn === task.turnId
        ? old
        : { turn: task.turnId, last: "", seen: new Set<string>(), waiting: false };
    this.state.set(task.taskId, s);
    if (this.state.size > 80) this.state.delete(this.state.keys().next().value ?? "");
    const list = notices(task, entries, mode);
    const result: Notice[] = [];
    for (const event of list) {
      if (event.id.startsWith("state/")) {
        if (s.last === event.id) continue;
        // Summary and detail arrive separately. Attaching an ID to the same
        // pending request should not read the request twice.
        const next = event.id.split("/")[1];
        const prev = s.last.split("/")[1];
        const waiting = next === "awaiting_approval" || next === "awaiting_answer";
        const hasDetail = !!entries?.some(
          (e) =>
            e.turnId === task.turnId &&
            ((e.kind === "approval" && e.approval.status === "pending") ||
              (e.kind === "question" && e.question.status === "pending")),
        );
        if (waiting && prev === next && s.waiting !== hasDetail) {
          if (hasDetail) s.last = event.id;
          s.waiting = hasDetail;
          continue;
        }
        s.last = event.id;
        s.waiting = waiting && hasDetail;
      } else {
        if (s.seen.has(event.id)) continue;
        s.seen.add(event.id);
        if (s.seen.size > 512) s.seen.delete(s.seen.values().next().value ?? "");
      }
      if (event.text) result.push(event);
    }
    return result;
  }
}
