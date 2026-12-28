import { randomUUID } from "node:crypto";
import type { AppSettings, Task, Usage } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

type Policy = AppSettings["idleCompaction"];
export function eligible(task: Task, policy: Policy, now: number, usage?: Usage) {
  return (
    policy !== "off" &&
    task.box === "active" &&
    task.state === "completed" &&
    !task.sideOf &&
    !task.delegate &&
    !task.secret &&
    !task.scheduleId &&
    !task.planReady &&
    !task.goal &&
    !task.pending &&
    !task.autoResume &&
    !task.folderMissing &&
    !task.recording &&
    task.permission === "ask" &&
    !!task.sessionId &&
    task.commands.some((c) => c.name === "compact") &&
    now - task.updatedAt >= (policy === "halfHour" ? 30 : 120) * 60000 &&
    !!usage?.size &&
    usage.used >= usage.size * 0.8
  );
}

export function idleCompaction(
  ledger: Ledger,
  policy: () => Policy,
  run: (taskId: string, commandId: string) => void,
) {
  const timer = setInterval(() => {
    const mode = policy();
    if (mode === "off") return;
    const { db } = ledger;
    for (const task of db.all("tasks")) {
      try {
        if (task.state !== "completed" || !task.sessionId || task.sideOf) continue;
        const row = db.get("turns", task.turnId);
        if (
          !row ||
          row.plan.compact ||
          row.plan.restartAction ||
          row.turn.helperNotice ||
          db.helpers.sent(row.turn.turnId) > 0 ||
          row.turn.undone ||
          row.turn.undonePaths.length ||
          row.turn.sessionId !== task.sessionId ||
          !eligible(task, mode, Date.now(), row.turn.usage) ||
          ledger.queue(task.taskId).length ||
          !db.get("agents", task.agentId)?.status.capabilities.resume ||
          db.get("contexts", task.taskId)
        )
          continue;
        run(task.taskId, randomUUID());
        break;
      } catch {
        // A workspace, permission, or adapter can become unavailable before enqueue.
      }
    }
  }, 60000).unref();
  return () => clearInterval(timer);
}
