import { randomUUID } from "node:crypto";
import {
  type AppSettings,
  type Capabilities,
  cacheWindow,
  type Task,
  type Turn,
  type Usage,
} from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

type Policy = AppSettings["idleCompaction"];
function safe(task: Task) {
  return (
    task.box === "active" &&
    task.state === "completed" &&
    !task.sideOf &&
    !task.delegate &&
    !task.secret &&
    !task.planReady &&
    !task.goal &&
    !task.pending &&
    !task.autoResume &&
    !task.folderMissing &&
    !task.recording &&
    task.permission === "ask" &&
    !!task.sessionId &&
    task.commands.some((c) => c.name === "compact")
  );
}
export function eligible(task: Task, policy: Policy, now: number, usage?: Usage) {
  return (
    policy !== "off" &&
    safe(task) &&
    !task.scheduleId &&
    now - task.updatedAt >= (policy === "halfHour" ? 30 : 120) * 60000 &&
    !!usage?.size &&
    usage.used >= usage.size * 0.8
  );
}

export function due(
  task: Task,
  turn: Turn,
  ttl: Capabilities["claudeCache"],
  settings: AppSettings,
  now: number,
) {
  if (!safe(task) || turn.state !== "completed" || !turn.endedAt || now < turn.endedAt)
    return false;
  if (turn.scheduledContinuation && settings.compactAfterSchedule && now - turn.endedAt < 60_000)
    return true;
  if (task.scheduleId) return false;
  const window = cacheWindow(turn, ttl, settings.cachePolicy);
  return !!window?.automatic && now >= window.alertAt && now < window.expiresAt;
}

export function idleCompaction(
  ledger: Ledger,
  policy: () => Policy,
  run: (taskId: string, commandId: string) => void,
  settings?: () => AppSettings,
) {
  const openedAt = Date.now();
  const timer = setInterval(() => {
    const mode = policy();
    const prefs = settings?.();
    const automatic = prefs && (prefs.compactAfterSchedule || prefs.cachePolicy.startsWith("auto"));
    if (mode === "off" && !automatic) return;
    const { db } = ledger;
    for (const task of db.all("tasks")) {
      try {
        if (task.state !== "completed" || !task.sessionId || task.sideOf) continue;
        const row = db.get("turns", task.turnId);
        const caps = db.get("agents", task.agentId)?.status.capabilities;
        const now = Date.now();
        if (
          !row ||
          row.plan.compact ||
          row.plan.restartAction ||
          row.turn.helperNotice ||
          db.helpers.sent(row.turn.turnId) > 0 ||
          row.turn.undone ||
          row.turn.undonePaths.length ||
          row.turn.sessionId !== task.sessionId ||
          (!eligible(task, mode, now, row.turn.usage) &&
            !(
              automatic &&
              row.turn.startedAt >= openedAt &&
              due(task, row.turn, caps?.claudeCache, prefs, now)
            )) ||
          ledger.queue(task.taskId).length ||
          !caps?.resume ||
          db.get("contexts", task.taskId)
        )
          continue;
        run(task.taskId, randomUUID());
        break;
      } catch {
        // A workspace, permission, or adapter can become unavailable before enqueue.
      }
    }
  }, 15000).unref();
  return () => clearInterval(timer);
}
