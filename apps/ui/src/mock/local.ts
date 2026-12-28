import { type AppClient, type BackgroundPlan, ServiceError } from "@olivercode/contracts";

export function localMock(params: URLSearchParams): AppClient["local"] {
  const managed = params.has("managed");
  const status: BackgroundPlan["status"] = {
    installed: params.has("service"),
    running: params.has("service"),
    platform: "win32",
    version: "0.1.0",
    name: "OliverCode",
    location: "任务计划程序 · OliverCode",
    available: true,
  };
  let pending: BackgroundPlan | undefined;
  return {
    subscribe: () => () => {},
    async backup() {
      return { backupId: crypto.randomUUID() };
    },
    async status() {
      return { ...status };
    },
    async plan({ action }) {
      pending = {
        action,
        planId: crypto.randomUUID(),
        status: { ...status },
        steps: [
          action === "install"
            ? "当前用户下次登录后启动，不打开窗口。"
            : action === "restart"
              ? "后台服务会重新启动，执行中的任务可能中断。"
              : action === "repair"
                ? "重新登记服务。"
                : "停止后台，保留任务、设置和备份。",
          status.location,
        ],
      };
      return pending;
    },
    async apply({ planId }) {
      if (!pending || planId !== pending.planId) throw new ServiceError("plan_expired");
      status.installed = !(pending.action === "remove" || pending.action === "uninstall");
      status.running = status.installed && pending.action === "restart";
      pending = undefined;
      return { ...status };
    },
    async policy() {
      return {
        source: managed ? "file" : "none",
        path: "C:\\Program Files\\OliverCode\\policy.json",
        policy: managed
          ? {
              schema: 1,
              revision: 7,
              agents: ["codex", "claude"],
              lockedAgentFields: params.has("lockedFields")
                ? { codex: ["path", "args"] }
                : undefined,
              permissionCeiling: "ask",
              disabled: ["network"],
              support: "信息中心 · 分机 305",
            }
          : undefined,
      };
    },
    async diagnostics() {
      const now = Date.now();
      const records = [
        "engine.tasks",
        "schedules.list",
        "engine.create",
        "health.check",
        "engine.task",
        "engine.usage",
      ].map((operation, i) => ({
        seq: 6 - i,
        operation,
        at: now - i * 11800,
        elapsed: [12, 32, 730, 105, 15, 584][i] ?? 0,
        error: i === 4 ? "untrusted_project" : undefined,
      }));
      return {
        records,
        failures: records.filter((r) => r.error),
        slow: [
          { operation: "engine.create", count: 3, maximum: 820, average: 649 },
          { operation: "engine.usage", count: 2, maximum: 684, average: 594 },
        ],
        samples: Array.from({ length: 90 }, (_, i) => ({
          at: now - (90 - i) * 5000,
          cpu: Math.round(13 + 7 * Math.sin(i / 4) + (i % 21 === 6 ? 45 : 0)),
          memory: Math.round((280 + i + 14 * Math.sin(i / 6)) * 1024 * 1024),
        })),
      };
    },
  };
}
