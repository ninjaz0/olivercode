// One wording for a task's state, used by the sidebar, the board and the task page.
import type { Task } from "@olivercode/contracts";

import { text } from "./text.ts";

export type Tone = "run" | "wait" | "done" | "idle" | "bad";
export const isWaiting = (t: Task) =>
  t.state === "awaiting_approval" || t.state === "awaiting_answer" || t.state === "login_required";
export const isBusy = (t: Task) => t.state === "running" || t.state === "queued" || isWaiting(t);
export function statusOf(t: Task): { tone: Tone; text: string } {
  if (t.folderMissing) return { tone: "bad", text: text.folderMissing };
  switch (t.state) {
    case "running":
      return {
        tone: "run",
        text: t.backingUp
          ? text.backing
          : t.progress
            ? text.step(t.progress.current, t.progress.label)
            : text.doing,
      };
    case "queued":
      return { tone: "idle", text: text.queued };
    case "awaiting_approval":
      return {
        tone: "wait",
        text: t.pendingUnclear ? text.unclear[t.pendingUnclear] : (t.pending ?? text.approval),
      };
    case "awaiting_answer":
      return { tone: "wait", text: t.pending ?? text.answer };
    case "login_required":
      return { tone: "wait", text: text.login };
    case "completed":
      return { tone: "done", text: t.summary ? text.files(t.summary.files) : text.completed };
    case "stopped":
      return { tone: "idle", text: text.halted };
    case "quota_exhausted":
      return { tone: "idle", text: text.exhausted };
    case "interrupted":
      return { tone: "idle", text: text.interrupted };
    case "failed":
      return { tone: "bad", text: text.failed };
  }
}
