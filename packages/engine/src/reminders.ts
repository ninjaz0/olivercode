import { randomUUID } from "node:crypto";
import {
  calendarDay,
  calendarTime,
  type Quota,
  type SnoozePresets,
  scheduleTime,
  type Task,
} from "@olivercode/contracts";
import { continuationQuota, nextQuotaCheck } from "@olivercode/usage";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import type { Scheduler } from "./scheduler.ts";

export function snoozeTimes(presets: SnoozePresets, now = Date.now()) {
  return presets.map(({ presetId, label, days, time }) => {
    const cadence = { kind: "daily", time } as const;
    const wakeAt = days
      ? calendarTime(cadence, calendarDay(now) + days * 86400000)
      : scheduleTime(cadence, now);
    if (!wakeAt || wakeAt <= now) throw new Error("invalid_snooze_time");
    return { presetId, label, wakeAt };
  });
}

// Unknown or incomplete meters are common. An explicit stop from any
// window, even on an otherwise successful turn, overrides a goal retry.
export function exhausted(quota: Quota) {
  const blocked = (state?: string | null) =>
    !!state &&
    ["exhausted", "depleted", "limit_reached", "blocked", "exceeded"].includes(state.toLowerCase());
  return (
    quota.kind === "known" &&
    quota.pools.some(
      (pool) =>
        blocked(pool.state) ||
        pool.meters.some(
          (m) =>
            blocked(m.status) ||
            (m.remaining != null && m.remaining <= 0) ||
            (m.usedPercent != null && m.usedPercent >= 100) ||
            (m.used != null && m.limit != null && m.used >= m.limit),
        ),
    )
  );
}

export function hasQuota(quota: Quota) {
  const available = (value?: string | null) =>
    !value ||
    ["ok", "normal", "available", "active", "healthy", "warning"].includes(value.toLowerCase());
  return (
    quota.kind === "known" &&
    quota.pools.length > 0 &&
    quota.pools.every(
      (p) =>
        available(p.state) &&
        p.meters.length > 0 &&
        p.meters.every((m) => {
          if (!available(m.status)) return false;
          const evidence = [];
          if (m.remaining != null) evidence.push(m.remaining > 0);
          if (m.usedPercent != null) evidence.push(m.usedPercent >= 0 && m.usedPercent < 100);
          if (m.limit != null && m.used != null) evidence.push(m.used >= 0 && m.limit > m.used);
          return evidence.length > 0 && evidence.every(Boolean);
        }),
    )
  );
}

export function wake(task: Task, reason: NonNullable<Task["wakeReason"]>) {
  if (task.sideOf || task.box !== "snoozed") return;
  task.box = "active";
  task.wakeAt = undefined;
  task.wakeOnQuota = false;
  task.wakeReason = reason;
  task.unread = true;
}

export class Reminders {
  private readonly ledger: Ledger;
  private readonly scheduler: Scheduler;
  private readonly global?: boolean | (() => boolean);
  private readonly launch: (id: string) => void;
  private readonly work = new Set<Promise<void>>();
  private timer?: NodeJS.Timeout;
  private scheduled = false;
  private running = false;
  constructor(
    ledger: Ledger,
    scheduler: Scheduler,
    global: boolean | (() => boolean) | undefined,
    launch: (id: string) => void,
  ) {
    this.ledger = ledger;
    this.scheduler = scheduler;
    this.global = global;
    this.launch = launch;
  }
  start() {
    this.running = true;
    this.tick();
  }
  async close() {
    this.running = false;
    clearTimeout(this.timer);
    await Promise.allSettled(this.work);
  }
  schedule() {
    if (!this.running || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.running) this.tick();
    });
  }
  private enabled(task: Task) {
    if (
      task.flowRunId ||
      task.sideOf ||
      task.delegate ||
      task.goal ||
      task.box === "archived" ||
      task.folderMissing ||
      task.state !== "quota_exhausted" ||
      this.ledger.db.get("turns", task.turnId)?.turn.helperNotice
    )
      return false;
    try {
      return (
        task.autoResume ||
        (typeof this.global === "function" ? this.global() : this.global === true)
      );
    } catch {
      return false;
    }
  }
  private wake(task: Task, reason: "quota" | "time") {
    wake(task, reason);
    this.ledger.saveTask(task);
  }
  observed(agentId: string, quota: Quota) {
    if (quota.kind !== "known") return;
    const { db } = this.ledger;
    db.transaction(() => {
      for (const task of db.all("tasks"))
        if (
          !task.sideOf &&
          task.agentId === agentId &&
          task.box === "snoozed" &&
          task.wakeOnQuota &&
          hasQuota(continuationQuota(quota, task.modelId))
        )
          this.wake({ ...task, quota }, "quota");
    });
  }
  cancel(matches: (task: Task) => boolean) {
    const { db } = this.ledger;
    db.transaction(() => {
      for (const task of db.all("tasks")) {
        if (task.state !== "quota_exhausted" || !matches(task)) continue;
        const row = this.ledger.turn(task.taskId, task.turnId);
        row.plan.quotaCancelled = true;
        row.plan.quotaProbe = undefined;
        row.plan.quotaChecked = true;
        db.put("turns", task.turnId, row, task.taskId);
        this.ledger.saveTask({
          ...task,
          autoResume: false,
          quotaRetry: undefined,
          quotaNotice: undefined,
          wakeOnQuota: false,
        });
      }
    });
  }
  private tick() {
    const { db } = this.ledger;
    clearTimeout(this.timer);
    const now = Date.now();
    let next = Infinity;
    for (const task of db.all("tasks")) {
      if (task.sideOf || task.delegate) continue;
      if (task.box === "snoozed" && task.wakeAt !== undefined) {
        if (task.wakeAt <= now) db.transaction(() => this.wake(task, "time"));
        else next = Math.min(next, task.wakeAt);
      }
      if (
        !task.resetsAt ||
        task.box === "archived" ||
        task.folderMissing ||
        task.state !== "quota_exhausted" ||
        (task.box === "snoozed" && !task.wakeOnQuota)
      )
        continue;
      const reset = Date.parse(task.resetsAt);
      if (!Number.isFinite(reset)) continue;
      if (reset > now) {
        next = Math.min(reset, next);
        continue;
      }
      const project = this.ledger.project(task.projectDir);
      if (!project.trusted || project.recoveryPending) continue;
      const auto = this.enabled(task);
      const row = db.get("turns", task.turnId);
      if (
        !row ||
        row.plan.quotaChecked ||
        ((row.plan.quotaCancelled || row.plan.automatic) && !task.wakeOnQuota)
      )
        continue;
      if (!auto && !(task.wakeOnQuota && task.box === "snoozed")) {
        if (!task.quotaNotice)
          db.transaction(() => this.ledger.saveTask({ ...task, quotaNotice: "due", unread: true }));
        continue;
      }
      // On desktop the registry is filled after the database opens.
      if (!this.scheduler.agents.has(task.agentId)) continue;
      if (task.quotaRetry?.at && task.quotaRetry.at > now) {
        next = Math.min(next, task.quotaRetry.at);
        continue;
      }
      // Commit the claim before opening the probe. A crash at either side
      // of this boundary leaves the final decision to the user.
      const command = {
        type: "refresh_quota" as const,
        commandId: randomUUID(),
        agentId: task.agentId,
      };
      db.transaction(() => {
        row.plan.quotaChecked = true;
        row.plan.quotaProbe = command.commandId;
        db.put("turns", task.turnId, row, task.taskId);
        this.ledger.receipt(command, "accepted");
      });
      const job = this.probe(
        task,
        command,
        auto && !row.plan.automatic && !row.plan.quotaCancelled,
      );
      this.work.add(job);
      const release = () => this.work.delete(job);
      job.then(release, release);
    }
    if (Number.isFinite(next))
      this.timer = setTimeout(() => this.tick(), Math.min(next - now, 2147483647)).unref();
  }
  private async probe(
    original: Task,
    command: { type: "refresh_quota"; commandId: string; agentId: string },
    auto: boolean,
  ) {
    const { db } = this.ledger;
    let quota: Quota = { kind: "unknown" };
    try {
      const result = await this.scheduler.inspect(command);
      if (result.status.login !== "unauthenticated") quota = result.quota;
      db.transaction(() => this.ledger.receipt(command, "done"));
    } catch {
      db.transaction(() => this.ledger.receipt(command, "failed", { error: "quota_unavailable" }));
    }
    const task = db.get("tasks", original.taskId);
    if (
      !this.running ||
      !task ||
      task.turnId !== original.turnId ||
      task.agentId !== original.agentId ||
      task.resetsAt !== original.resetsAt ||
      pathKey(task.workDir) !== pathKey(original.workDir) ||
      task.state !== "quota_exhausted" ||
      this.ledger.db.get("turns", task.turnId)?.turn.helperNotice
    )
      return;
    const row = this.ledger.turn(task.taskId, task.turnId);
    const project = this.ledger.project(task.projectDir);
    if (
      row.plan.quotaCancelled ||
      row.plan.quotaProbe !== command.commandId ||
      (task.box === "snoozed" && !task.wakeOnQuota) ||
      !project.trusted ||
      project.recoveryPending ||
      task.box === "archived"
    )
      return;
    task.quota = quota;
    const applicable = continuationQuota(quota, task.modelId);
    const ready = hasQuota(applicable);
    const insufficient = exhausted(applicable);
    const mayContinue = auto && this.enabled(task) && !row.plan.automatic;
    const notify = task.box === "snoozed" && task.wakeOnQuota;
    const attempt = task.quotaRetry?.attempt ?? 0;
    const retry = insufficient && mayContinue ? nextQuotaCheck(attempt, Date.now()) : undefined;
    db.transaction(() => {
      task.quotaRetry = retry;
      task.quotaNotice = undefined;
      if (retry) {
        row.plan.quotaChecked = false;
        db.put("turns", task.turnId, row, task.taskId);
      } else if (!ready && (mayContinue || notify)) {
        task.quotaNotice = insufficient ? "insufficient" : "unknown";
        if (attempt) task.quotaRetry = { attempt };
        task.autoResume = false;
        task.unread = true;
      }
      if (ready && notify) this.wake(task, "quota");
      else this.ledger.saveTask(task);
    });
    if (ready && mayContinue) {
      try {
        this.launch(task.taskId);
      } catch {
        /* Trust or recovery state may have changed during the probe. */
      }
    }
  }
}
