import type { Task } from "@olivercode/contracts";
import type { Result } from "../app/workflows.ts";
export type SentItem = Result<"prompt_history">["items"][number];

export function recalled(row: SentItem, taskId?: string) {
  const files = row.attachments.filter((a) => a.type === "image" || row.taskId === taskId);
  return { files, missing: row.unavailable + row.attachments.length - files.length };
}

export function maySuggest(task: Task | undefined, now = Date.now()) {
  return !!(
    task?.state === "completed" &&
    task.box === "active" &&
    !task.sideOf &&
    !task.delegate &&
    !task.scheduleId &&
    !task.pending &&
    !task.recording &&
    !task.planReady &&
    task.goal?.state !== "active" &&
    task.endedAt &&
    task.endedAt <= now &&
    now - task.endedAt < 180000
  );
}
