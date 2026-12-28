// Work cut off by a normal quit goes on by itself after the next launch, once, if the user
// turned that on. Interrupted replies require a separate opt-in and a cold launch.
import type { QueuedMessage, Task, Usage } from "@olivercode/contracts";
import { checkMessage } from "./input.ts";
import type { Ledger } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";
import { digest } from "./store.ts";

type Cut = [taskId: string, turnId: string, queueDigest?: string];

function nearlyFull(usage?: Usage) {
  return !!usage && usage.size > 0 && usage.used / usage.size >= 0.85;
}

function sameHead(head: QueuedMessage | undefined, fingerprint: string): head is QueuedMessage {
  return (
    !!head && head.paused && !head.uncertain && digest({ ...head, paused: false }) === fingerprint
  );
}

export class Resumes {
  private readonly ledger: Ledger;
  private readonly scheduler: Scheduler;
  private readonly launch: (taskId: string, compact: boolean, interrupted: boolean) => void;
  private readonly allowInterrupted: (task: Task) => boolean;
  private readonly interrupted = new Map<string, string>();
  private readonly release: (message: QueuedMessage) => void;
  private readonly enabled: (task: Task) => boolean;
  // This handoff exists only during this launch. Ledger.interrupt always
  // pauses the queue on disk, even between compact success and delivery.
  private readonly compacting = new Map<string, { turnId: string; fingerprint: string }>();
  private waiting: Cut[] = [];
  constructor(
    ledger: Ledger,
    scheduler: Scheduler,
    launch: Resumes["launch"],
    release: Resumes["release"],
    enabled: (task: Task) => boolean,
    allowInterrupted: (task: Task) => boolean,
  ) {
    this.ledger = ledger;
    this.scheduler = scheduler;
    this.launch = launch;
    this.release = release;
    this.enabled = enabled;
    this.allowInterrupted = allowInterrupted;
  }
  // Only exclude the turn that dispatched work or still has a busy child.
  // A completed helper from an earlier turn must not block normal continuation.
  private excluded(tasks: Iterable<Task>) {
    const roots = new Set<string>();
    for (const t of tasks) {
      if (t.delegate && (active(t.state) || t.state === "queued")) roots.add(t.delegate.rootTaskId);
    }
    return (task: Task) =>
      task.sideOf ||
      task.delegate ||
      task.secret ||
      roots.has(task.taskId) ||
      this.ledger.db.helpers.sent(task.turnId) > 0 ||
      this.ledger.db.get("turns", task.turnId)?.turn.helperNotice;
  }
  // Call before stopping anything. The result is only worth saving once everything has stopped.
  collect(enabled: (task: Task) => boolean) {
    const tasks = new Map(this.ledger.db.all("tasks").map((t) => [t.taskId, t]));
    const excluded = this.excluded(tasks.values());
    const running: Cut[] = [];
    const queued: Cut[] = [];
    const usage = new Map<string, Usage>();
    for (const { turn, plan } of this.ledger.db.all("turns")) {
      const task = tasks.get(turn.taskId);
      if (!task || task.sideOf) continue;
      if (turn.sessionId && turn.sessionId === task.sessionId && !turn.undone) {
        if (turn.usage) usage.set(turn.taskId, turn.usage);
        else if (plan.compact && turn.state === "completed") usage.delete(turn.taskId);
      }
      if (task.turnId !== turn.turnId || plan.restartAction || !enabled(task) || excluded(task))
        continue;
      // Approval of a preparation command is one-shot and held in memory.
      const command = plan.commandId
        ? this.ledger.db.get("commands", plan.commandId)?.command
        : undefined;
      if (command?.type === "create" && command.copy?.setupPlanId) continue;
      if (task.state === "running" && !task.pending) {
        const head = this.ledger.queue(task.taskId)[0];
        if (this.enabled(task) && head && (plan.compact || nearlyFull(usage.get(task.taskId)))) {
          if (
            head.paused ||
            head.uncertain ||
            head.targetTurnId !== turn.turnId ||
            (head.when !== "next_turn" && head.when !== "next_step") ||
            task.box !== "active" ||
            task.flowRunId ||
            task.scheduleId ||
            task.goal ||
            task.recording ||
            task.planReady ||
            turn.mode !== "do" ||
            !turn.sessionId ||
            turn.sessionId !== task.sessionId
          )
            continue;
          running.push([task.taskId, task.turnId, digest(head)]);
        } else running.push([task.taskId, task.turnId]);
      } else if (task.state === "queued") queued.push([task.taskId, task.turnId]);
    }
    return [...running, ...queued];
  }
  // Detect interrupted work before Ledger.interrupt withdraws pending requests.
  // Never persist these candidates: a second failure must not trigger a loop.
  beforeInterrupt() {
    const { db } = this.ledger;
    if (db.get("resumes", "next")?.length) return;
    for (const [id, turnId] of this.collect(this.allowInterrupted)) {
      const task = this.ledger.task(id);
      const { turn, plan } = this.ledger.turn(id, turnId);
      if (
        task.state !== "running" ||
        !this.canResume(task) ||
        !turn.before ||
        turn.after ||
        turn.agentEndedAt ||
        turn.mode !== "do" ||
        turn.sessionId !== task.sessionId ||
        plan.compact ||
        plan.automatic ||
        plan.goalId ||
        plan.challenge ||
        plan.awaitingPrompt ||
        plan.seedId ||
        !db.get("agents", task.agentId)?.status.capabilities.resume
      )
        continue;
      // Require evidence that the prompt reached this session. A tool, a
      // steering message or a request makes its effects ambiguous.
      const entries = db.all("entries", id).filter((e) => e.turnId === turnId);
      if (
        !entries.some((e) => e.kind === "message" && e.role === "assistant" && e.text.trim()) ||
        entries.some(
          (e) =>
            e.kind === "tool" ||
            e.kind === "approval" ||
            e.kind === "file" ||
            e.kind === "question" ||
            e.kind === "plan" ||
            (e.kind === "message" && e.role === "steering"),
        )
      )
        continue;
      this.interrupted.set(id, turnId);
    }
  }
  private canResume(task: Task) {
    return (
      this.allowInterrupted(task) &&
      task.box === "active" &&
      task.sessionId &&
      task.permission === "ask" &&
      !task.pending &&
      !task.goal &&
      !task.flowRunId &&
      !task.scheduleId &&
      !task.recording &&
      !task.planReady &&
      !task.nativeHelpers?.length &&
      !task.backupSkipped &&
      !this.ledger.queue(task.taskId).length
    );
  }
  save(cut: Cut[]) {
    this.ledger.db.transaction(() => this.ledger.db.put("resumes", "next", cut));
  }
  // Out of the database before the first one starts, so a task that brings the app down with it
  // is not started again on every launch.
  open(enabled?: (task: Task) => boolean) {
    const { db } = this.ledger;
    const cut = db.get("resumes", "next") ?? [];
    if (cut.length) db.transaction(() => db.remove("resumes", "next"));
    if (enabled)
      this.waiting = (cut.length ? cut : [...this.interrupted]).filter(([id]) => {
        const task = db.get("tasks", id);
        return task && enabled(task);
      });
    this.run();
  }
  // The desktop app adds its AIs after the engine has opened, so this runs again then.
  run() {
    if (!this.waiting.length) return;
    const excluded = this.excluded(this.ledger.db.all("tasks"));
    this.waiting = this.waiting.filter(([taskId, turnId, fingerprint]) => {
      const task: Task | undefined = this.ledger.db.get("tasks", taskId);
      if (
        task?.turnId !== turnId ||
        task.state !== "interrupted" ||
        excluded(task) ||
        task.box === "archived" ||
        task.folderMissing
      )
        return false;
      if (!this.scheduler.agents.has(task.agentId)) return true;
      try {
        if (
          fingerprint &&
          (!this.enabled(task) ||
            task.box !== "active" ||
            task.goal ||
            !sameHead(this.ledger.queue(taskId)[0], fingerprint))
        )
          return false;
        const interrupted = this.interrupted.get(taskId) === turnId;
        if (interrupted) {
          const { turn, changes } = this.ledger.turn(taskId, turnId);
          if (
            !this.canResume(task) ||
            turn.sessionId !== task.sessionId ||
            !turn.after ||
            !turn.mayIncludeUserChanges ||
            turn.skipped.length ||
            turn.undone ||
            turn.undonePaths.length ||
            changes?.length !== 0
          )
            return false;
        }
        this.launch(taskId, !!fingerprint, interrupted);
        if (fingerprint)
          this.compacting.set(taskId, { turnId: this.ledger.task(taskId).turnId, fingerprint });
      } catch (error) {
        // No replacement session and no automatic fallback to sending text.
        if (fingerprint && error instanceof Error && error.message === "unsupported")
          this.ledger.db.transaction(() =>
            this.ledger.saveTask({ ...task, reason: "compact_unsupported" }),
          );
      }
      return false;
    });
  }
  completed(taskId: string, turnId: string) {
    const pending = this.compacting.get(taskId);
    if (pending?.turnId !== turnId) return;
    this.compacting.delete(taskId);
    const task = this.ledger.task(taskId);
    const head = this.ledger.queue(taskId)[0];
    if (
      !this.enabled(task) ||
      task.turnId !== turnId ||
      task.state !== "completed" ||
      this.excluded(this.ledger.db.all("tasks"))(task) ||
      task.box !== "active" ||
      task.planReady ||
      task.goal ||
      task.pending ||
      task.summary?.files ||
      nearlyFull(this.ledger.turn(taskId, turnId).turn.usage) ||
      !sameHead(head, pending.fingerprint)
    )
      return;
    try {
      checkMessage(head);
      // The enqueue transaction removes exactly this paused head and records
      // the new turn in one commit. All other messages keep their barriers.
      this.release(head);
    } catch {
      // A trust, agent, size or permission change leaves the original paused.
    }
  }
}
