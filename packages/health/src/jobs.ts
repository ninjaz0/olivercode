import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
  MaintenanceKind,
  MaintenancePlan,
  MaintenanceStatus,
  UsageSettings,
} from "@olivercode/contracts";
import { ServiceError } from "@olivercode/contracts";
import { retentionCutoff } from "@olivercode/usage";
import { discardPartial, type Operation, type Outcome, type Plan } from "./maintenance.ts";

type Options = {
  executable: string;
  worker: string;
  file: string;
  searchSql: string;
  days: () => UsageSettings["keepDays"];
  busy: () => boolean;
  changed: () => void;
  pruned: () => void;
};
export function jobs(options: Options) {
  let job: MaintenanceStatus | undefined;
  let running: { jobId: string; pid?: number; done: Promise<void>; cancel(): void } | undefined;
  let closed = false;
  const plans = new Map<string, { plan: Plan; expires: number; days: number }>();
  function start(kind: MaintenanceKind, expected?: Plan) {
    if (closed || running || options.busy()) throw new ServiceError("busy");
    const jobId = randomUUID();
    const op: Operation = {
      file: options.file,
      jobId,
      kind,
      searchSql: options.searchSql,
      expected,
      before: expected?.before ?? retentionCutoff(options.days(), Date.now()),
    };
    const child = fork(options.worker, [], {
      execPath: options.executable,
      execArgv: [],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        SystemRoot: process.env.SystemRoot,
        TMPDIR: process.env.TMPDIR,
        TEMP: process.env.TEMP,
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    let cancelled = false;
    const result = Promise.withResolvers<Outcome | Plan>();
    let reply: { value?: Outcome | Plan; code?: string } | undefined;
    child.once("message", (message: NonNullable<typeof reply>) => {
      reply = message;
    });
    child.once("error", () => {
      reply = { code: "maintenance_failed" };
    });
    child.once("close", async () => {
      if (kind === "repair" && expected && !reply?.value)
        await discardPartial(options.file, jobId).catch(() => {});
      running = undefined;
      if (reply?.value) result.resolve(reply.value);
      else
        result.reject(
          new ServiceError(cancelled ? "cancelled" : (reply?.code ?? "maintenance_failed")),
        );
    });
    const done = result.promise.then(
      () => {},
      () => {},
    );
    running = {
      jobId,
      pid: child.pid,
      done,
      cancel: () => {
        cancelled = true;
        child.kill();
      },
    };
    child.send(op);
    return { jobId, result: result.promise };
  }
  function run(plan: Plan) {
    const { jobId, result } = start(plan.kind, plan);
    const current: MaintenanceStatus = { kind: plan.kind, state: "running", jobId };
    job = current;
    options.changed();
    void result
      .then(
        (value) => {
          job = { ...current, state: "completed", ...value };
        },
        (e: ServiceError) => {
          job = {
            ...current,
            state: e.code === "cancelled" ? "cancelled" : "failed",
            code: e.code,
          };
        },
      )
      .finally(() => {
        if (plan.kind === "clean") options.pruned();
        options.changed();
      });
    return current;
  }
  return {
    get process() {
      if (job?.state !== "running" || job.jobId !== running?.jobId || !running.pid)
        return undefined;
      return { pid: running.pid, checkId: job.jobId, kind: job.kind };
    },
    get status() {
      return job;
    },
    get running() {
      return !!running;
    },
    async preview(kind: MaintenanceKind): Promise<MaintenancePlan> {
      const days = options.days();
      const plan = (await start(kind).result) as Plan;
      plans.clear();
      plans.set(plan.planId, { plan, expires: Date.now() + 5 * 60_000, days });
      const { revision: _, before: __, ...publicPlan } = plan;
      return publicPlan;
    },
    run(id: string) {
      const entry = plans.get(id);
      plans.delete(id);
      if (!entry || entry.expires < Date.now() || entry.days !== options.days())
        throw new ServiceError("stale_plan");
      return run(entry.plan);
    },
    async automatic(kind: "clean" | "reclaim", allowed: () => boolean) {
      const days = options.days();
      const plan = (await start(kind).result) as Plan;
      if (!allowed() || days !== options.days() || plan.problems.length) return;
      if (kind === "reclaim" && (plan.reusable < 64 * 1024 ** 2 || plan.reusable < plan.bytes / 5))
        return;
      run(plan);
      await running?.done;
    },
    async interrupt(id?: string) {
      if (id && (!running || job?.state !== "running" || job.jobId !== id))
        throw new ServiceError("job_finished");
      running?.cancel();
      await running?.done;
    },
    async close() {
      closed = true;
      plans.clear();
      await this.interrupt();
    },
  };
}
