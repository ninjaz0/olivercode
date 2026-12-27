// One wording for a task's state, used by the sidebar, the board and the task page.
import type { Task } from "@olivercode/contracts";

import { relativeLabel } from "../pages/task/path.ts";
import { text } from "./text.ts";

export type Tone = "run" | "wait" | "done" | "idle" | "bad";
export const isWaiting = (t: Task) =>
  t.state === "awaiting_approval" || t.state === "awaiting_answer" || t.state === "login_required";
export const isBusy = (t: Task) => t.state === "running" || t.state === "queued" || isWaiting(t);
// The sidebar has a single short line. Keep the filename when the adapter sends a long path.
function summary(task: Task, label: string) {
  const value = relativeLabel(task.workDir, label);
  const split = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  if (split < 8 || value.length < 24) return value;
  const dir = Array.from(value.slice(0, split));
  const name = Array.from(value.slice(split + 1));
  return [dir.slice(0, 6).join(""), "…", name.slice(-12).join("")].join("");
}
export function statusOf(t: Task): { tone: Tone; text: string } {
  if (t.folderMissing) return { tone: "bad", text: text.folderMissing };
  switch (t.state) {
    case "running":
      return {
        tone: "run",
        text: t.backingUp
          ? text.backing
          : t.progress
            ? text.step(t.progress.current, summary(t, t.progress.label))
            : text.doing,
      };
    case "queued":
      return { tone: "idle", text: text.queued };
    case "awaiting_approval":
      return {
        tone: "wait",
        text: t.pendingUnclear
          ? text.unclear[t.pendingUnclear]
          : summary(t, t.pending ?? text.approval),
      };
    case "awaiting_answer":
      return { tone: "wait", text: relativeLabel(t.workDir, t.pending ?? text.answer) };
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
