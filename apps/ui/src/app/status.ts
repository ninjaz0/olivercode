// One wording for a task's state, used by the sidebar, the board and the task page.
import type { Task } from "@olivercode/contracts";
import { h } from "../pages/task/Helpers/text.ts";

import { relativeLabel } from "../pages/task/path.ts";
import { text } from "./text.ts";

export type Tone = "run" | "wait" | "done" | "idle" | "bad";
const asking = (t: Task) =>
  t.state === "awaiting_approval" || t.state === "awaiting_answer" || t.state === "login_required";
// A finished plan waits for the user, but nothing is running that a quit could cut off.
export const hasPlan = (t: Task) => t.state === "completed" && !!t.planReady;
export const isWaiting = (t: Task) => asking(t) || hasPlan(t);
export const isBusy = (t: Task) => t.state === "running" || t.state === "queued" || asking(t);

export function taskFailure(reason?: string) {
  const f = text.failure;
  switch (reason) {
    case "transport_lost":
      return { text: f.network, action: "continue" } as const;
    case "rate_limited":
      return { text: f.rate, action: "continue" } as const;
    case "max_tokens":
    case "max_turn_requests":
      return { text: f.limit, action: "continue" } as const;
    case "context_exhausted":
      return { text: f.context, action: "context" } as const;
    case "overloaded":
      return { text: f.busy, action: "continueOrSwitch" } as const;
    case "billing_error":
      return { text: f.billing, action: "switch" } as const;
    case "policy_denied":
    case "refusal":
      return { text: f.declined, action: "rephrase" } as const;
    case "version_mismatch":
    case "unsupported_config":
      return { text: f.version, action: "update" } as const;
    case "startup_timeout":
      return { text: f.startup, action: "retry" } as const;
    case "not_installed":
      return { text: f.missing, action: "settings" } as const;
    case "login_timeout":
      return { text: f.login, action: "login" } as const;
  }
}

export function canCompact(task: Task, resume: boolean | undefined) {
  return !!task.sessionId && resume !== false && task.commands.some((c) => c.name === "compact");
}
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
  if (t.secret) return { tone: "wait", text: h.request };
  if (t.workspace.kind === "copy") {
    if (t.workspace.state === "preparing") return { tone: "run", text: text.copying };
    if (t.workspace.state !== "ready") return { tone: "bad", text: text.copyMissing };
  }
  if (t.recording) return { tone: "run", text: text.recording };
  if (t.folderMissing) return { tone: "bad", text: text.folderMissing };
  switch (t.state) {
    case "running":
      if (t.waitingForCommand) return { tone: "run", text: "等后台命令跑完" };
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
      if (t.planReady) return { tone: "wait", text: text.planReady };
      return { tone: "done", text: t.summary ? text.files(t.summary.files) : text.completed };
    case "stopped":
      return { tone: "idle", text: text.halted };
    case "quota_exhausted":
      return { tone: "idle", text: text.exhausted };
    case "interrupted":
      return { tone: "idle", text: text.interrupted };
    case "failed":
      return { tone: "bad", text: taskFailure(t.reason)?.text ?? text.failed };
  }
}
