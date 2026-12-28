import type {
  AppClient,
  HealthBackup,
  HealthItem,
  HealthState,
  MaintenancePlan,
} from "@olivercode/contracts";

export function healthMock(params: URLSearchParams): AppClient["health"] {
  const listeners = new Set<Parameters<AppClient["health"]["subscribe"]>[0]>();
  const sample = params.get("health");
  const pressure = sample === "pressure";
  const memory = pressure ? 8 * 1024 ** 3 : 16 * 1024 ** 3;
  const available = pressure ? 253238272 : 4343587840;
  let items: HealthItem[] = pressure
    ? [
        { taskId: "form", turnId: "form-1", memory: 2110000000, cpu: 42, children: 4 },
        {
          kind: "action",
          title: "检查页面和按钮",
          taskId: "form",
          checkId: crypto.randomUUID(),
          memory: 980000000,
          children: 2,
        },
        { taskId: "book", turnId: "book-1", memory: 702000000, cpu: 28, children: 2 },
        { kind: "quota", agentId: "claude", checkId: crypto.randomUUID(), memory: 97000000 },
      ]
    : [];
  const state: HealthState = { active: false, power: { locked: false, battery: false } };
  let plans: MaintenancePlan[] = [];
  let backups: HealthBackup[] =
    sample === "empty"
      ? []
      : [{ id: crypto.randomUUID(), at: Date.now() - 86400000, bytes: 5536444 }];
  const emit = () => {
    for (const listener of listeners) listener({ type: "changed", state: structuredClone(state) });
  };
  return {
    async status() {
      if (sample === "error") throw new Error("unavailable");
      return structuredClone(state);
    },
    async check() {
      if (sample === "error") throw new Error("unavailable");
      state.reading = {
        at: Date.now(),
        available,
        memory,
        free: pressure ? 250000000 : 63076581376,
        ioMs: pressure ? 460 : 2,
        cpu: pressure ? 94 : 23,
        warnings: pressure ? ["memory", "cpu", "disk", "io"] : [],
      };
      emit();
      return state.reading;
    },
    async battery() {
      return { ok: true };
    },
    async capacity() {
      if (sample === "error") throw new Error("unavailable");
      return { memory, available, perTask: 1536 * 1024 ** 2, recommended: pressure ? 2 : 4 };
    },
    async tasks() {
      if (sample === "error") throw new Error("unavailable");
      return structuredClone(items);
    },
    async stop({ taskId, turnId }) {
      items = items.filter(
        (item) => !("turnId" in item && item.taskId === taskId && item.turnId === turnId),
      );
      return { ok: true };
    },
    async stopCheck({ checkId }) {
      items = items.filter((item) => !("checkId" in item && item.checkId === checkId));
      return { ok: true };
    },
    async preview({ kind }) {
      if (sample === "error") throw new Error("busy");
      const plan: MaintenancePlan = {
        planId: crypto.randomUUID(),
        kind,
        bytes: 27823448,
        reusable: 5491232,
        records: 42,
        expired: 6,
        free: 6332452864,
        problems: sample === "pressure" ? ["space"] : [],
      };
      plans = [plan];
      return plan;
    },
    async run({ planId }) {
      const plan = plans.find((p) => p.planId === planId);
      if (!plan) throw new Error("stale_plan");
      plans = [];
      const jobId = crypto.randomUUID();
      const { kind } = plan;
      state.job = { jobId, kind, state: "running" };
      emit();
      setTimeout(() => {
        if (state.job?.jobId !== jobId || state.job.state !== "running") return;
        state.job = { jobId, kind, state: "completed" };
        if (kind === "repair") {
          backups = [{ id: jobId, at: Date.now(), bytes: plan.bytes }, ...backups];
          state.job.backupId = jobId;
        } else if (kind === "clean") state.job.removed = plan.expired;
        else state.job.reclaimed = plan.reusable;
        emit();
      }, 1500);
      return state.job;
    },
    async cancel({ jobId }) {
      if (state.job?.jobId === jobId) state.job.state = "cancelled";
      emit();
      return { ok: true };
    },
    async backups() {
      return structuredClone(backups);
    },
    async removeBackups({ ids }) {
      backups = backups.filter((b) => !ids.includes(b.id));
      return { ok: true };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
