import type { EnginePort, Task } from "@olivercode/contracts";
import { issue, once } from "../composer/model.ts";
import { inheritReminder } from "./organize/move.ts";
import { currentRoute, go } from "./route.ts";

// Works on the same files as the original. Only when its separate copy is gone does the new
// task get one of its own, made from the original folder.
export async function branch(engine: EnginePort, task: Task, entryId?: string) {
  const { taskId } = task;
  const source = currentRoute();
  await once(engine, JSON.stringify(["branch", taskId, entryId]), async () => {
    const newTaskId = crypto.randomUUID();
    await issue(engine, {
      type: "branch",
      taskId,
      newTaskId,
      entryId,
      copy: task.workspace.kind === "copy" && task.workspace.state !== "ready" ? {} : undefined,
    });
    if (task.groupId) await inheritReminder(engine, task.groupId, [newTaskId]).catch(() => {});
    if (currentRoute() === source) go({ page: "task", taskId: newTaskId });
  });
}
