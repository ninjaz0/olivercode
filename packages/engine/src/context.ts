import type { Command, Task } from "@olivercode/contracts";
import { pauseGoal, saveGoal } from "./goals.ts";
import { portable } from "./handoff.ts";
import { entryBase, type Ledger } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";

type ContextCommand = Extract<Command, { type: "switch_agent" | "clear_context" }>;

export function historyPrompt(ledger: Ledger, task: Task, text: string) {
  return portable(ledger, task, text).text;
}

export function resetSession(ledger: Ledger, task: Task, mode: "clear" | "history") {
  ledger.seeds.assign(task.taskId);
  ledger.db.remove("branches", task.taskId);
  task.sessionId = undefined;
  task.planReady = undefined;
  if (mode === "clear") saveGoal(ledger, task);
  else pauseGoal(task);
  task.nothingToReport = undefined;
  task.commands = [];
  task.nativeHelpers = undefined;
  task.backgroundResume = undefined;
  task.autoResume = false;
  task.quotaRetry = undefined;
  task.quotaNotice = undefined;
  task.resetsAt = undefined;
  ledger.pause(task.taskId);
  ledger.db.put("contexts", task.taskId, mode, task.taskId);
}

export async function changeContext(ledger: Ledger, scheduler: Scheduler, c: ContextCommand) {
  const { db } = ledger;
  const { taskId } = c;
  const old = ledger.task(taskId);
  if (ledger.project(old.workDir).recoveryPending) throw new Error("recovery_pending");
  const switching = c.type === "switch_agent";
  const disconnect = !switching && c.disconnect;
  if (!switching && (active(old.state) || old.state === "queued")) throw new Error("task_busy");
  if (switching) scheduler.factory(c.agentId);
  db.transaction(() => {
    ledger.receipt(c, "accepted");
    ledger.pause(taskId);
    if (old.state === "queued") ledger.finish(old, "stopped", "stopped");
  });
  try {
    if (active(old.state)) await scheduler.stop(taskId, "stopped");
    await scheduler.stopServices((s) => s.taskId === taskId);
    await scheduler.discard(taskId);
    return db.transaction(() => {
      const task = ledger.task(taskId);
      if (switching) {
        task.agentId = c.agentId;
        task.modelId = c.modelId;
        task.settings = c.settings ?? {};
        task.permission = "ask";
        task.quota = { kind: "unknown" };
        task.configOptions = db.get("agents", task.agentId)?.status.configOptions ?? [];
      }
      resetSession(ledger, task, switching || disconnect ? "history" : "clear");
      if (task.reason === "session_lost" || task.reason === "account_changed")
        task.reason = undefined;
      ledger.saveEntry({
        ...entryBase(task),
        kind: "divider",
        divider: switching
          ? "agent_changed"
          : disconnect
            ? "session_disconnected"
            : "context_cleared",
        permissionReset: switching && old.permission !== "ask" ? true : undefined,
        agentId: switching ? task.agentId : undefined,
        modelId: switching ? task.modelId : undefined,
      });
      ledger.saveTask(task);
      return ledger.receipt(c, "done");
    });
  } catch {
    return db.transaction(() => ledger.receipt(c, "failed", { error: "context_change_failed" }));
  }
}
