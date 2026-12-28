import type { AppSettings, Task } from "@olivercode/contracts";
import { effectiveSettings, type NoticeKind, noticeMode } from "@olivercode/contracts";
import { text } from "./text.ts";

const asking = (task: Task) =>
  task.state === "awaiting_answer" ||
  task.state === "awaiting_approval" ||
  task.state === "login_required";
const planned = (task: Task) => task.state === "completed" && !!task.planReady;
export const waiting = (task: Task) => asking(task) || planned(task);
export const working = (task: Task) => task.state === "running" || task.state === "queued";
// Something a quit would cut off. A plan waiting to be read is not.
export const active = (task: Task) => working(task) || asking(task);

export function label(task: Task) {
  switch (task.state) {
    case "awaiting_approval":
      return text.approve;
    case "awaiting_answer":
      return text.answer;
    case "login_required":
      return text.login;
    case "running":
      return text.running;
    case "queued":
      return text.queued;
    case "quota_exhausted":
      return text.quota;
    case "completed":
      if (task.planReady) return text.plan;
      return task.summary ? text.finished(task.summary.files) : text.done;
    case "failed":
      return text.failed;
    default:
      return text.interrupted;
  }
}
export function noticeKind(task: Task): NoticeKind | undefined {
  if (waiting(task)) return "waiting";
  if (task.state === "completed") return "finished";
  if (task.state === "failed" || task.state === "interrupted") return "failed";
  if (task.state === "quota_exhausted") return "quota";
}
export function allowsNotice(task: Task, settings: AppSettings, kind = noticeKind(task)) {
  const { noticePolicy } = effectiveSettings(settings, task.projectDir, task.taskId);
  if (!kind || noticePolicy === "off" || noticeMode(settings.notify, kind) === "off") return false;
  return (
    noticePolicy === "normal" ||
    kind === "waiting" ||
    kind === "failed" ||
    (kind === "quota" && !settings.autoResumeQuota && !task.autoResume)
  );
}
export function notice(task: Task, prefs: AppSettings["notify"]) {
  if (task.sideOf) return;
  // Between two rounds of a goal there is nothing to come and look at yet.
  if (task.state === "completed" && (task.nothingToReport || task.goal?.state === "active")) return;
  const kind = noticeKind(task);
  if (!kind || noticeMode(prefs, kind) === "off") return;
  return {
    taskId: task.taskId,
    title: task.title || text.app,
    body: task.pending ?? label(task),
    action: task.state === "completed" ? text.result : text.view,
  };
}
export function plain(value: string) {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").slice(0, 160);
}
