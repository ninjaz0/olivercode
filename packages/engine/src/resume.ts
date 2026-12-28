// Work cut off by a normal quit goes on by itself after the next launch, once, if the user
// turned that on. After a crash nobody knows what brought the app down, so nothing restarts.
import type { Task } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";

export class Resumes {
  private readonly ledger: Ledger;
  private readonly scheduler: Scheduler;
  private readonly launch: (taskId: string) => void;
  // Task and turn, in the order they should start.
  private waiting: [string, string][] = [];
  constructor(ledger: Ledger, scheduler: Scheduler, launch: (taskId: string) => void) {
    this.ledger = ledger;
    this.scheduler = scheduler;
    this.launch = launch;
  }
  // Call before stopping anything. The result is only worth saving once everything has stopped.
  collect() {
    const tasks = new Map(this.ledger.db.all("tasks").map((t) => [t.taskId, t]));
    const running: [string, string][] = [];
    const queued: [string, string][] = [];
    for (const { turn, plan } of this.ledger.db.all("turns")) {
      const task = tasks.get(turn.taskId);
      if (!task || task.turnId !== turn.turnId || task.sideOf) continue;
      // Approval of a preparation command is one-shot and held in memory.
      const command = plan.commandId
        ? this.ledger.db.get("commands", plan.commandId)?.command
        : undefined;
      if (command?.type === "create" && command.copy?.setupPlanId) continue;
      if (active(task.state)) running.push([task.taskId, task.turnId]);
      else if (task.state === "queued") queued.push([task.taskId, task.turnId]);
    }
    return [...running, ...queued];
  }
  save(cut: [string, string][]) {
    this.ledger.db.transaction(() => this.ledger.db.put("resumes", "next", cut));
  }
  // Out of the database before the first one starts, so a task that brings the app down with it
  // is not started again on every launch.
  open(enabled: boolean) {
    const { db } = this.ledger;
    const cut = db.get("resumes", "next") ?? [];
    if (cut.length) db.transaction(() => db.remove("resumes", "next"));
    if (enabled) this.waiting = cut;
    this.run();
  }
  // The desktop app adds its AIs after the engine has opened, so this runs again then.
  run() {
    this.waiting = this.waiting.filter(([taskId, turnId]) => {
      const task: Task | undefined = this.ledger.db.get("tasks", taskId);
      if (
        task?.turnId !== turnId ||
        task.state !== "interrupted" ||
        task.box === "archived" ||
        task.folderMissing
      )
        return false;
      if (!this.scheduler.agents.has(task.agentId)) return true;
      try {
        this.launch(taskId);
      } catch {
        // It stays interrupted, with "continue" for the user to press.
      }
      return false;
    });
  }
}
