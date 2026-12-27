import type { TaskState } from "@olivercode/contracts";

const running = [
  "awaiting_approval",
  "awaiting_answer",
  "completed",
  "stopped",
  "failed",
  "quota_exhausted",
  "interrupted",
  "login_required",
] as const;
const transitions: Record<TaskState, readonly TaskState[]> = {
  queued: ["running", "stopped", "interrupted"],
  running,
  awaiting_answer: ["running", ...running.filter((s) => s !== "awaiting_answer")],
  awaiting_approval: ["running", ...running.filter((s) => s !== "awaiting_approval")],
  completed: ["queued"],
  stopped: ["queued"],
  failed: ["queued"],
  quota_exhausted: ["queued"],
  interrupted: ["queued"],
  login_required: ["queued"],
};
export function transition(from: TaskState, to: TaskState) {
  if (!transitions[from].includes(to)) throw new Error("invalid_transition");
  return to;
}
export function active(state: TaskState) {
  return state === "running" || state === "awaiting_approval" || state === "awaiting_answer";
}
