import type { Command, Task } from "@olivercode/contracts";
import { pauseGoal, saveGoal } from "./goals.ts";
import { entryBase, type Ledger } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";

type ContextCommand = Extract<Command, { type: "switch_agent" | "clear_context" }>;

export function historyPrompt(ledger: Ledger, task: Task, text: string) {
  const budget = ledger.handoffChars?.() ?? 12000;
  if (!budget) return text;
  const { db } = ledger;
  const all = db.all("entries", task.taskId);
  const floor = all.findLastIndex((e) => e.kind === "divider" && e.divider === "context_cleared");
  const visible = all.slice(floor + 1);
  const ids = new Set(visible.map((e) => e.turnId));
  const rows = db
    .all("turns", task.taskId)
    .filter((r) => ids.has(r.turn.turnId) && !r.turn.undone && !r.turn.undonePaths.length);
  const kept = new Set(rows.map((r) => r.turn.turnId));
  const messages = visible.flatMap((e) =>
    e.kind === "message" && e.role !== "thought" && kept.has(e.turnId) ? [e] : [],
  );
  if (!messages.length) return text;
  const first = messages.find((m) => m.role === "user");
  const files = [...new Set(rows.flatMap((r) => r.changes?.map((c) => c.path) ?? []))]
    .slice(-80)
    .join("、");
  const latest = rows.at(-1)?.turn;
  const step =
    latest?.steps?.find((s) => s.status === "in_progress") ??
    latest?.steps?.findLast((s) => s.status === "completed");
  const recent = new Set(rows.slice(-5).map((r) => r.turn.turnId));
  const lines = visible
    .filter((e) => e !== first && recent.has(e.turnId))
    .flatMap((e) => {
      if (e.kind === "message" && e.role !== "thought") return [`${e.role} ${e.text}`];
      if (e.kind === "plan" && e.markdown && !e.removed) return [`方案 ${e.markdown}`];
      return [];
    })
    .join("\n");
  // Command arguments can include private values. Carry just the program and
  // outcome across the boundary to a new session or a different provider.
  const commands = visible
    .flatMap((e) => {
      if (e.kind !== "tool" || !e.command || !recent.has(e.turnId)) return [];
      const program = /^\s*([\w.-]{1,80})(?:\s|$)/.exec(e.command)?.[1];
      return [`${program ?? "命令"} ${e.status}`];
    })
    .slice(-4);
  const prefix = [
    `最早的要求 ${(first?.text ?? "").slice(0, 1800)}`,
    `改过的文件 ${files.slice(-1600)}`,
    `上次进度 ${latest?.state ?? ""} ${(step?.content ?? "").slice(0, 400)}`,
    commands.join("\n"),
  ].join("\n");
  // Never trim the current request. Charge both metadata and messages to history.
  const head = prefix.slice(0, lines ? Math.floor(budget / 2) : budget);
  const left = budget - head.length - 1;
  const history = left > 0 ? head + "\n" + lines.slice(-left) : head;
  return [
    "以下是历史记录，仅供参考。请以当前文件和本次请求为准。",
    history.toWellFormed(),
    "历史记录结束。本次请求",
    text,
  ].join("\n");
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
  task.autoResume = false;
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
