import type { Command, Goal, Report, Task, TaskState } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { exhausted } from "./reminders.ts";
import type { TurnRecord } from "./store.ts";

export type GoalCommand = Extract<Command, { type: "set_goal" | "pause_goal" }>;
export interface GoalRun {
  goal: Goal;
  tracker: { id: string; unchanged: boolean; report?: Report };
}

export function newGoal(
  id: string,
  goal: NonNullable<Extract<Command, { type: "set_goal" }>["goal"]>,
  report?: Report,
): GoalRun {
  return {
    goal: { text: goal.text, maxRounds: goal.maxRounds ?? 10, round: 0, state: "active" },
    tracker: { id, unchanged: false, report },
  };
}

export function changeGoal(ledger: Ledger, task: Task, command: GoalCommand): GoalRun | undefined {
  if (command.type === "set_goal")
    return command.goal ? newGoal(command.commandId, command.goal) : undefined;
  const goal = task.goal;
  const tracker = ledger.db.get("goals", task.taskId);
  if (!goal || !tracker) throw new Error("no_goal");
  if (command.paused) {
    pauseGoal(task);
    return { goal, tracker };
  }
  if (goal.state === "met") throw new Error("invalid_transition");
  if (goal.state === "limit" || goal.state === "stuck" || goal.round >= goal.maxRounds)
    return newGoal(command.commandId, goal, tracker.report);
  return { goal: { ...goal, state: "active" }, tracker };
}

export function pauseGoal(task: Task) {
  if (task.goal?.state === "active") task.goal.state = "paused";
}

export function saveGoal(ledger: Ledger, task: Task, run?: GoalRun) {
  task.goal = run?.goal;
  if (run) ledger.db.put("goals", task.taskId, run.tracker, task.taskId);
  else ledger.db.remove("goals", task.taskId);
}

// Called in the turn completion transaction. A replacement has a new id even
// when its text is unchanged, so a late answer cannot satisfy the new goal.
export function finishGoal(
  ledger: Ledger,
  task: Task,
  row: TurnRecord,
  to: TaskState,
  met: boolean,
) {
  const goal = task.goal;
  if (!goal) return;
  if (to !== "completed" || row.turn.mode === "plan" || row.plan.compact || task.box !== "active") {
    pauseGoal(task);
    if (to === "quota_exhausted") row.plan.quotaCancelled = true;
    return;
  }
  if (
    row.turn.noBackup ||
    exhausted(task.quota) ||
    ledger.db.get("agents", task.agentId)?.status.login === "unauthenticated"
  )
    pauseGoal(task);
  const tracker = ledger.db.get("goals", task.taskId);
  if (!tracker) {
    pauseGoal(task);
    return;
  }
  if (!row.plan.goalId) {
    tracker.unchanged = false;
    ledger.db.put("goals", task.taskId, tracker, task.taskId);
    return;
  }
  if (row.plan.goalId !== tracker.id || row.turn.goalRound !== goal.round + 1) return;
  goal.round++;
  const unchanged = row.changes?.length === 0;
  if (met) goal.state = "met";
  else if (goal.round >= goal.maxRounds) goal.state = "limit";
  else if (unchanged && tracker.unchanged) goal.state = "stuck";
  tracker.unchanged = unchanged;
  ledger.db.put("goals", task.taskId, tracker, task.taskId);
}
