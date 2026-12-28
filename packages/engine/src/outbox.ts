import { randomUUID } from "node:crypto";
import type { Command, QueuedMessage, ScheduledDelivery, Task } from "@olivercode/contracts";
import { checkMessage } from "./input.ts";
import { entryBase, type Ledger, requireValue } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";

type Change = Extract<
  Command,
  { type: "enqueue" | "edit_queued" | "remove_queued" | "send_queued" }
>;

// A user can move a task, switch its AI or change permissions while a
// scheduled message is waiting. A stale approval must not follow it.
export function checkDelivery(task: Task, target: ScheduledDelivery) {
  if (
    task.projectDir !== target.projectDir ||
    task.workDir !== target.projectDir ||
    task.agentId !== target.agentId ||
    task.sideOf ||
    task.workspace.kind !== "folder" ||
    (target.modelId && task.modelId && target.modelId !== task.modelId) ||
    (task.scheduleId && task.scheduleId !== target.scheduleId)
  )
    throw new Error("task_changed");
  if (task.permission !== "ask" && task.permission !== target.permission)
    throw new Error("permission_changed");
}

export class Outbox {
  private readonly ledger: Ledger;
  private readonly scheduler: Scheduler;
  private readonly launch: (message: QueuedMessage) => void;
  private readonly sending = new Map<string, { queueId: string; done: Promise<void> }>();
  private closed = false;
  private readonly steps = new Set<string>();
  constructor(ledger: Ledger, scheduler: Scheduler, launch: (message: QueuedMessage) => void) {
    this.ledger = ledger;
    this.scheduler = scheduler;
    this.launch = launch;
  }
  command(c: Change) {
    const { ledger } = this;
    const { taskId, queueId } = c;
    const task = ledger.task(taskId);
    if (task.box === "archived" && c.type !== "remove_queued") throw new Error("archived");
    if (
      c.type === "send_queued" &&
      (active(task.state) || task.state === "queued") &&
      ledger.turn(taskId, task.turnId).plan.restartAction === "compact"
    )
      throw new Error("task_busy");
    if (this.sending.get(taskId)?.queueId === queueId) throw new Error("already_sending");
    const messages = ledger.queue(taskId);
    const index = messages.findIndex((m) => m.queueId === queueId);
    if (c.type === "enqueue") {
      if (c.targetTurnId && c.targetTurnId !== task.turnId) throw new Error("changed");
      if (index >= 0) throw new Error("duplicate_queue_id");
      const paused =
        !!c.scheduled &&
        (task.state === "interrupted" ||
          task.state === "stopped" ||
          task.state === "failed" ||
          task.state === "quota_exhausted" ||
          task.state === "login_required" ||
          task.goal?.state === "paused" ||
          !!task.planReady);
      if (c.scheduled) checkDelivery(task, c.scheduled);
      messages.push({
        scheduled: c.scheduled,
        queueId,
        taskId,
        at: Date.now(),
        when:
          c.scheduled &&
          (task.state !== "running" ||
            c.scheduled.fresh ||
            task.recording ||
            ledger.turn(taskId, task.turnId).plan.compact)
            ? "next_turn"
            : c.when,
        targetTurnId: task.turnId,
        text: c.text,
        attachments: c.attachments,
        paused,
      });
    } else {
      const message = requireValue(messages[index], "unknown_queue_id");
      if (c.type === "remove_queued") messages.splice(index, 1);
      else if (c.type === "edit_queued") {
        message.text = c.text;
        if (c.attachments !== undefined) message.attachments = c.attachments;
      } else {
        if (messages.slice(0, index).some((m) => m.paused)) throw new Error("queue_paused");
        message.paused = false;
        message.uncertain = undefined;
        message.targetTurnId = task.turnId;
        message.when = message.scheduled ? "next_turn" : "now";
      }
      if (c.type !== "remove_queued") checkMessage(message);
    }
    const receipt = ledger.db.transaction(() => {
      ledger.saveQueue(taskId, messages);
      return ledger.receipt(c, "done");
    });
    this.deliver(taskId);
    return receipt;
  }
  deliver(taskId: string, step = false) {
    if (this.closed) return;
    if (this.sending.has(taskId)) {
      if (step) this.steps.add(taskId);
      return;
    }
    const { ledger, scheduler } = this;
    const messages = ledger.queue(taskId);
    const barrier = messages.findIndex((m) => m.paused);
    const available = barrier < 0 ? messages : messages.slice(0, barrier);
    if (!available.length) return;
    const task = ledger.task(taskId);
    const immediate = available.find((m) => m.when === "now" || m.when === "interrupt");
    const next =
      immediate ??
      (step
        ? available.find(
            (m) => m.when === "next_step" && (!m.targetTurnId || m.targetTurnId === task.turnId),
          )
        : undefined) ??
      available[0];
    if (!next) return;
    try {
      checkMessage(next);
      if (next.scheduled) {
        checkDelivery(task, next.scheduled);
        if (task.planReady || !ledger.project(task.projectDir).trusted)
          throw new Error("task_changed");
      }
    } catch {
      ledger.db.transaction(() => ledger.pause(taskId));
      return;
    }
    if (
      task.box === "archived" ||
      (task.state === "queued" && !ledger.turn(task.taskId, task.turnId).plan.goalId)
    )
      return;
    if (!active(task.state)) {
      try {
        this.launch(next);
      } catch {
        ledger.db.transaction(() => ledger.pause(taskId));
      }
      return;
    }
    if (
      task.state !== "running" ||
      next.when === "next_turn" ||
      ledger.turn(taskId, task.turnId).plan.compact
    )
      return;
    if (next.targetTurnId && next.targetTurnId !== task.turnId) return;
    const canSteer = task.commandPromptReady || scheduler.steering(taskId);
    if (
      canSteer === undefined ||
      (next.when === "next_step" && !task.commandPromptReady && (!step || !canSteer))
    )
      return;
    const done = (
      canSteer && next.when !== "interrupt"
        ? this.steer(next)
        : scheduler.stop(taskId, "stopped", true)
    )
      .catch(() => ledger.db.transaction(() => ledger.pause(taskId)))
      .finally(() => {
        this.sending.delete(taskId);
        this.deliver(taskId, this.steps.delete(taskId));
      });
    this.sending.set(taskId, { queueId: next.queueId, done });
  }
  private async steer(message: QueuedMessage) {
    const { ledger, scheduler } = this;
    const { taskId, text, attachments, queueId } = message;
    const task = ledger.task(taskId);
    const agent = scheduler.live(taskId);
    const command = { type: "steer" as const, commandId: randomUUID(), taskId, text, attachments };
    // A lost acknowledgement must never cause an implicit retry.
    ledger.db.transaction(() => {
      ledger.receipt(command, "accepted");
      ledger.saveQueue(
        taskId,
        ledger
          .queue(taskId)
          .map((m) => (m.queueId === queueId ? { ...m, paused: true, uncertain: true } : m)),
      );
    });
    try {
      await agent.steer(text, attachments);
    } catch {
      ledger.db.transaction(() => ledger.receipt(command, "failed", { error: "steering_failed" }));
      return;
    }
    ledger.db.transaction(() => {
      ledger.saveQueue(
        taskId,
        ledger.queue(taskId).filter((m) => m.queueId !== queueId),
      );
      ledger.saveEntry({
        ...entryBase(task),
        kind: "message",
        role: "steering",
        scheduleRunId: message.scheduled?.runId,
        text,
        attachments,
      });
      ledger.receipt(command, "done");
    });
  }
  close() {
    this.closed = true;
  }
  async settled() {
    await Promise.allSettled([...this.sending.values()].map((v) => v.done));
  }
}
