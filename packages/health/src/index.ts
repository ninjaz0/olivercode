import { dirname } from "node:path";
import {
  type HealthApi,
  type HealthReading,
  type HealthSettings,
  type HealthState,
  type PowerState,
  type Service,
  ServiceError,
  type Task,
  type UsageSettings,
} from "@olivercode/contracts";
import { type Check, type Owned, taskReadings } from "./activity.ts";
import { jobs } from "./jobs.ts";
import { listBackups, removeBackups } from "./maintenance.ts";
import { capacity, pauseReason, sampler, seconds } from "./monitor.ts";

export { createBackup } from "./maintenance.ts";
export { capacity } from "./monitor.ts";

type Options = {
  file: string;
  executable: string;
  worker: string;
  searchSql: string;
  settings: () => { health: HealthSettings; usage: UsageSettings };
  owned: () => Owned[];
  checks?: () => Check[];
  stop: (taskId: string) => Promise<void>;
  tasks: Task[];
  pruned: () => void;
  sample?: ReturnType<typeof sampler>;
  releaseMemory?: () => void;
};
export function createHealth(options: Options) {
  const listeners = new Set<(state: HealthState) => void>();
  const activeTasks = new Set<string>();
  const sample = options.sample ?? sampler(dirname(options.file));
  const prefs = () => options.settings().health;
  let power: PowerState = { locked: false, battery: false };
  let reading: HealthReading | undefined;
  let sampling: Promise<HealthReading> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false,
    automatic = false;
  let lastRelease = 0;
  let previousRetention = options.settings().usage.keepDays;
  let nextMaintenance = Date.now() + 5 * 60_000;
  const busy = () => !!activeTasks.size;
  const paused = () => pauseReason(prefs(), power);
  const maintenance = jobs({
    ...options,
    busy,
    days: () => options.settings().usage.keepDays,
    changed: publish,
  });
  function checks(): Check[] {
    const running = maintenance.process;
    const list = options.checks?.() ?? [];
    if (running)
      return [...list, { ...running, stop: () => maintenance.interrupt(running.checkId) }];
    return list;
  }
  const state = (): HealthState => ({
    power,
    active: busy(),
    paused: paused(),
    reading,
    job: maintenance.status,
  });
  function publish() {
    if (!closed) for (const listener of listeners) listener(state());
  }
  function check() {
    sampling ??= sample(prefs().protectLinux)
      .then((value) => {
        reading = value;
        if (
          !closed &&
          process.platform === "linux" &&
          prefs().protectLinux &&
          value.warnings.includes("memory") &&
          value.at - lastRelease > 60_000
        ) {
          lastRelease = value.at;
          options.releaseMemory?.();
        }
        publish();
        return value;
      })
      .finally(() => {
        sampling = undefined;
      });
    return sampling;
  }
  function allowed() {
    return !closed && !busy() && !paused() && !reading?.warnings.length;
  }
  async function tick() {
    try {
      if (closed || paused()) return;
      await check();
      if (!allowed() || automatic || maintenance.running || Date.now() < nextMaintenance) return;
      nextMaintenance = Date.now() + 86400000;
      automatic = true;
      try {
        if (prefs().autoClean && options.settings().usage.keepDays)
          await maintenance.automatic("clean", () => allowed() && prefs().autoClean);
        if (allowed() && prefs().reclaim)
          await maintenance.automatic("reclaim", () => allowed() && prefs().reclaim);
      } finally {
        automatic = false;
      }
    } catch {
      /* An unavailable reading or busy database must never stop the timer. */
    } finally {
      schedule();
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (!paused() && !closed) timer = setTimeout(tick, seconds(prefs(), busy()) * 1000).unref();
  }
  function refresh() {
    const retention = options.settings().usage.keepDays;
    const changed = retention !== previousRetention;
    if (changed) nextMaintenance = Date.now() + 5 * 60_000;
    previousRetention = retention;
    if (
      maintenance.running &&
      (busy() ||
        changed ||
        (automatic &&
          (!allowed() ||
            (maintenance.status?.kind === "reclaim" ? !prefs().reclaim : !prefs().autoClean))))
    )
      void maintenance.interrupt();
    publish();
    schedule();
  }
  function observe(id: string, task?: Task) {
    const was = busy();
    if (task && ["running", "queued", "awaiting_approval", "awaiting_answer"].includes(task.state))
      activeTasks.add(id);
    else activeTasks.delete(id);
    if (was !== busy()) refresh();
  }
  for (const task of options.tasks) observe(task.taskId, task);
  schedule();
  const service: Service<typeof HealthApi> = {
    handlers: {
      async status() {
        return state();
      },
      async battery({ level }) {
        const next = level ?? undefined;
        if (next !== power.level) {
          power = { ...power, level: next };
          refresh();
        }
        return { ok: true };
      },
      check,
      capacity: () => capacity(prefs().protectLinux),
      tasks: () => taskReadings(() => [...options.owned(), ...checks()]),
      async stopCheck({ checkId }) {
        const check = checks().find((c) => c.checkId === checkId);
        if (!check) throw new ServiceError("task_changed");
        await check.stop();
        return { ok: true };
      },
      async stop({ taskId, turnId }) {
        if (!options.owned().some((o) => o.taskId === taskId && o.turnId === turnId))
          throw new ServiceError("task_changed");
        await options.stop(taskId);
        return { ok: true };
      },
      async preview({ kind }) {
        return maintenance.preview(kind);
      },
      async run({ planId }) {
        return maintenance.run(planId);
      },
      async cancel({ jobId }) {
        await maintenance.interrupt(jobId);
        return { ok: true };
      },
      async backups() {
        return listBackups(options.file);
      },
      async removeBackups({ ids }) {
        if (maintenance.running) throw new ServiceError("busy");
        await removeBackups(options.file, ids);
        return { ok: true };
      },
    },
    subscribe(listener) {
      const notify = (state: HealthState) => listener({ type: "changed", state });
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      listeners.clear();
      await maintenance.close();
    },
  };
  return {
    ...service,
    observe,
    refresh,
    power(next: PowerState) {
      power = { ...power, ...next };
      refresh();
    },
    async beforeWrite() {
      if (maintenance.running) await maintenance.interrupt();
    },
  };
}
