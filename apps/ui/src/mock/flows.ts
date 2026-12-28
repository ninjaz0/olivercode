import {
  type AppClient,
  type Flow,
  FlowDefinition,
  type FlowRun,
  FlowSummary,
  FlowsApi,
  flowStep,
  ServiceError,
} from "@olivercode/contracts";

const id = () => crypto.randomUUID();
const now = Date.now();
const samples = [
  {
    title: "处理新工单",
    trigger: { kind: "issue", filter: { label: "缺陷" } },
    steps: [
      {
        kind: "ai",
        id: "read",
        title: "看懂问题",
        prompt: "看看手机上为什么点菜单没反应。",
        from: ["input.title"],
      },
      { kind: "ai", id: "fix", title: "改代码", prompt: "修复触摸操作，再用窄屏试一次。" },
      { kind: "ask", id: "ask", title: "你同意", question: "改动看过了吗？可以合并就点继续。" },
      { kind: "ai", id: "merge", title: "合并", prompt: "打开合并计划，等我核对版本和改动。" },
      { kind: "ai", id: "reply", title: "回复工单", prompt: "拟一份回复。" },
    ],
  },
  {
    title: "发布新版网站",
    trigger: {
      kind: "hook",
      conditions: [{ path: "action", op: "equals", value: "opened" }],
      fields: [{ name: "标题", path: "title" }],
    },
    steps: [
      {
        kind: "ai",
        id: "test",
        title: "跑一遍检查",
        prompt: "检查新版网站。",
        from: ["input.标题"],
      },
      { kind: "ai", id: "notes", title: "生成说明", prompt: "整理发布说明。" },
      { kind: "ai", id: "send", title: "上传", prompt: "把更新发到预览环境。" },
      { kind: "ai", id: "browser", title: "打开网页确认", prompt: "看看发布结果。" },
    ],
  },
  {
    title: "汇总昨天的订单",
    trigger: { kind: "schedule", cadence: { kind: "daily", time: "09:00" } },
    steps: [
      {
        kind: "ai",
        id: "total",
        title: "汇总订单",
        prompt: "汇总昨天的订单，核对合计。",
        output: { 一致: "boolean", 表格: "string", 差额: "number" },
      },
      {
        kind: "branch",
        id: "check",
        title: "核对合计",
        field: "total.一致",
        equals: true,
        yes: "send",
        no: "review",
      },
      {
        kind: "ask",
        id: "review",
        title: "等我核对",
        question: "合计不一致，可以继续吗？",
        from: ["total.表格", "total.差额"],
      },
      {
        kind: "ai",
        id: "send",
        title: "发到店长群",
        prompt: "核对表格，确认后发到店长群。",
        from: ["total.表格"],
      },
    ],
  },
  {
    title: "整理供应商报价",
    trigger: { kind: "manual" },
    steps: [
      { kind: "ai", id: "read", title: "读取报价单", prompt: "读取本月的报价单。" },
      { kind: "ai", id: "compare", title: "比较单价", prompt: "按单价从低到高排好。" },
      {
        kind: "ai",
        id: "write",
        title: "汇总差价",
        prompt: "按每种原料汇总差价，列出可以节省的金额。",
        output: { 差价: "number" },
      },
    ],
  },
];

export function flowsMock(scene: string, params: URLSearchParams): AppClient["flows"] {
  const projectDir = params.get("os") === "mac" ? "/文稿/咖啡店网站" : "D:\\咖啡店网站";
  let preferences = { enabled: true, skipped: 100 };
  const listeners = new Set<() => void>();
  const flows: Flow[] = [],
    runs: FlowRun[] = [];
  const paths = new Map<string, string>();
  function emit() {
    for (const l of listeners) l();
  }
  function requireFlow(flowId: string) {
    const f = flows.find((f) => f.flowId === flowId);
    if (!f) throw new ServiceError("flow_changed");
    return f;
  }
  function read(runId: string) {
    const run = runs.find((r) => r.runId === runId);
    if (!run) throw new ServiceError("flow_run_missing");
    return run;
  }
  function start(
    flow: Flow,
    state: FlowRun["state"],
    time = Date.now(),
    n = flow.definition.steps.length,
  ) {
    const run: FlowRun = {
      flow,
      flowId: flow.flowId,
      revision: flow.revision,
      runId: id(),
      source: "manual",
      startedAt: time,
      versions: { [flow.flowId]: flow.revision },
      title: flow.definition.title,
      tags: [],
      input: {},
      receipts: [],
      state,
    };
    if (state === "done" || state === "failed") run.endedAt = time + 3000;
    if (state === "failed") run.reason = "invalid_output";
    for (const [i, s] of flow.definition.steps.slice(0, n).entries()) {
      const last = i === n - 1;
      const status =
        !last || state === "done"
          ? "done"
          : state === "failed"
            ? "failed"
            : state === "waiting"
              ? "ask"
              : "sent";
      if (last && !run.endedAt) run.current = s.id;
      run.receipts.push({
        stepId: s.id,
        startedAt: time + 500 * i,
        state: status,
        attempt: 1,
        token: id(),
        error: last ? run.reason : undefined,
        endedAt: status === "done" || status === "failed" ? time + 500 * (i + 1) : undefined,
        taskId: s.kind === "ai" ? "done" : undefined,
        result:
          status !== "done"
            ? undefined
            : s.id === "total"
              ? { 一致: false, 表格: "昨天共 46 笔。订单合计 1,326 元，收款 1,308 元。", 差额: 18 }
              : s.kind === "branch"
                ? { matched: false }
                : { text: "已核对资料，结果已保存在任务里。" },
      });
    }
    runs.unshift(run);
    emit();
    return run;
  }
  if (!params.has("empty") && ["flow", "jobhk", "auto"].includes(scene)) {
    for (const [i, sample] of samples.entries()) {
      const flow: Flow = {
        flowId: id(),
        revision: 1,
        definition: FlowDefinition.parse({ ...sample, agentId: "codex", version: 1 }),
        projectDir,
        enabled: true,
      };
      flows.push(flow);
      if (i === 1) paths.set(flow.flowId, "http://127.0.0.1:49651/hook/9f2c6cda");
      const run = start(
        flow,
        i === 0 ? "waiting" : i === 1 ? "running" : i === 2 ? "done" : "failed",
        now - ([300000, 66000, 3800000, 86400000][i] ?? 0),
        i === 2 ? 4 : 3,
      );
      if (!i) run.subject = "#58 手机上点菜单没反应";
    }
  }
  const status = (flowId: string) => ({
    url: paths.get(flowId),
    storage: "memory" as const,
    deliveries: [
      {
        at: now - 60000,
        status: "started" as const,
        runId: runs.find((r) => r.flowId === flowId)?.runId,
      },
      { at: now - 91000, status: "duplicate" as const },
      { at: now - 6400000, status: "filtered" as const, reason: "condition:1" },
      { at: now - 6640000, status: "rejected" as const, reason: "signature" },
    ],
  });
  const launch = (f: Flow) => {
    const i = f.definition.steps.findIndex((s) => s.kind === "ask" || s.kind === "command");
    return FlowSummary.parse(i >= 0 ? start(f, "waiting", Date.now(), i + 1) : start(f, "done"));
  };
  return {
    list: async () => ({
      flows: [...flows],
      preferences,
      recent: flows.flatMap((f) =>
        runs
          .filter((r) => r.flowId === f.flowId)
          .slice(0, 1)
          .map((r) =>
            FlowSummary.parse({
              ...r,
              progress: Object.fromEntries(r.receipts.map((item) => [item.stepId, item.state])),
            }),
          ),
      ),
    }),
    preferences: async (value) => {
      preferences = value;
      emit();
      return { ok: true };
    },
    save: async (input) => {
      const { flowId, revision, ...rest } = FlowsApi.methods.save.input.parse(input);
      const flow = { ...rest, flowId: flowId ?? id(), revision: revision + 1 };
      if (flowId) flows.splice(flows.indexOf(requireFlow(flowId)), 1, flow);
      else flows.unshift(flow);
      emit();
      return flow;
    },
    remove: async ({ flowId }) => {
      flows.splice(flows.indexOf(requireFlow(flowId)), 1);
      emit();
      return { ok: true };
    },
    start: async ({ flowId }) => launch(requireFlow(flowId)),
    retry: async ({ runId }) => launch(requireFlow(read(runId).flowId)),
    read: async ({ runId }) => structuredClone(read(runId)),
    history: async ({ flowId }) => ({
      runs: runs.filter((r) => r.flowId === flowId).map((r) => FlowSummary.parse(r)),
    }),
    stop: async ({ runId }) => {
      const r = read(runId);
      r.state = "stopped";
      r.endedAt = Date.now();
      r.current = undefined;
      emit();
      return { ok: true };
    },
    rename: async ({ runId, title, tags }) => {
      Object.assign(read(runId), { title, tags });
      emit();
      return { ok: true };
    },
    pending: async () => ({
      items: runs.flatMap((r) =>
        r.state === "waiting"
          ? r.receipts.flatMap((item) => {
              const step = flowStep(r, item.stepId);
              return item.state === "ask" && step
                ? [
                    {
                      title: r.title,
                      token: item.token,
                      stepId: item.stepId,
                      projectDir,
                      runId: r.runId,
                      label: step.kind === "ask" ? step.question : step.title,
                    },
                  ]
                : [];
            })
          : [],
      ),
    }),
    answer: async ({ runId, token, action, answer }) => {
      const r = read(runId),
        item = r.receipts.find((x) => x.token === token);
      if (!item) throw new ServiceError("flow_changed");
      r.state = action === "stop" ? "stopped" : "done";
      r.endedAt = Date.now();
      r.current = undefined;
      item.state = action === "stop" ? "cancelled" : "done";
      item.endedAt = r.endedAt;
      item.result = { answer: answer ?? "" };
      if (r.state === "done")
        for (const s of r.flow.definition.steps.slice(r.receipts.length))
          r.receipts.push({
            stepId: s.id,
            token: id(),
            attempt: 1,
            startedAt: Date.now(),
            endedAt: Date.now(),
            state: "done",
            taskId: "done",
          });
      emit();
      return { ok: true };
    },
    signal: async () => ({ ok: true }),
    hook: async ({ flowId }) => status(flowId),
    configure: async ({ flowId, rotate }) => {
      if (rotate || !paths.has(flowId)) paths.set(flowId, `http://127.0.0.1:49651/hook/${id()}`);
      emit();
      return status(flowId);
    },
    subscribe(listener) {
      const notify = () => listener({ type: "flows" });
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}
