import { randomUUID } from "node:crypto";
import {
  Flow,
  type FlowAction,
  type FlowDefinition,
  FlowRun,
  type FlowStep,
  type FlowsApi,
  type FlowTrigger,
  type Handlers,
} from "@olivercode/contracts";
import { type AppCall, refuse, stale } from "./app.ts";
import {
  type ActionScope,
  appPermission,
  listPage,
  permissionLabel,
  untrusted,
} from "./app-policy.ts";
import { cadenceLabel } from "./app-services.ts";

function describeTrigger(t: FlowTrigger) {
  switch (t.kind) {
    case "manual":
      return "手动开始";
    case "schedule":
      return cadenceLabel(t.cadence) + (t.catchUp ? "，错过补最近一次" : "，错过不补");
    case "issue":
      return [
        "新工单",
        t.filter.scope?.scope,
        t.filter.tracker,
        t.filter.label,
        t.filter.query,
        t.filter.state,
        t.filter.assignee,
      ]
        .filter(Boolean)
        .join(" · ");
    case "pull":
      return `新合并请求 · ${t.scope.repo.host}/${t.scope.repo.owner}/${t.scope.repo.name} · ${t.scope.account} ${t.label ?? ""}`;
    case "hook":
      return [
        "本机收到已验签的请求",
        ...t.conditions.map(
          (c) =>
            `${c.path} ${{ equals: "等于", not: "不等于", in: "属于", prefix: "开头是", exists: "存在" }[c.op]} ${c.value}`,
        ),
        t.eventPath && `按 ${t.eventPath} 去重`,
        ...t.fields.map((f) => `${f.path} → ${f.name}`),
        t.merge && `按 ${t.merge.path} 合并 ${t.merge.seconds} 秒`,
      ]
        .filter(Boolean)
        .join(" · ");
  }
}
export function stepsForApproval(d: FlowDefinition, flows: Flow[]) {
  const title = (key: string) =>
    key === "end" ? "结束" : (d.steps.find((s) => s.id === key)?.title ?? key);
  const names = new Map(
    d.steps
      .flatMap<FlowStep>((s) => (s.kind === "parallel" ? s.actions : [s]))
      .map((s) => [s.id, s.title]),
  );
  const field = (name: string) => {
    const [id, key] = name.split(".");
    return `${id === "input" ? "输入" : (names.get(id ?? "") ?? id)}的「${key}」`;
  };
  function action(step: FlowStep | FlowAction): string {
    switch (step.kind) {
      case "ai":
        return [
          step.agentId ?? d.agentId,
          step.modelId,
          step.copy && "单独一份",
          step.prompt,
          step.output && `交回 ${Object.keys(step.output).join("、")}`,
        ]
          .filter(Boolean)
          .join(" · ");
      case "ask":
        return [
          `等我回答「${step.question}」`,
          step.choices?.map((c) => c.label).join("、"),
          step.requireAnswer && "必须填写回答",
          step.link,
        ]
          .filter(Boolean)
          .join(" · ");
      case "command":
        return `另问我一次再运行命令\n${step.command}`;
      case "branch":
        return `${field(step.field)} 等于 ${step.equals === true ? "是" : step.equals === false ? "否" : String(step.equals)} 就做「${title(step.yes)}」，否则做「${title(step.no)}」`;
      case "call":
        return `调用「${flows.find((f) => f.flowId === step.flowId)?.definition.title ?? "找不到的流程"}」`;
      case "wait":
        return step.forMs
          ? `等 ${step.forMs / 1000} 秒`
          : `等到 ${new Date(step.until ?? 0).toLocaleString("zh-CN")}`;
      case "checks":
        return `等 ${step.scope.repo.owner}/${step.scope.repo.name} ${typeof step.number === "number" ? `#${step.number}` : field(step.number)} ${{ passed: "检查通过", merged: "合并", closed: "关闭" }[step.until]}`;
      case "parallel":
        return `同时做\n${step.actions.map((a) => describe(a)).join("\n")}`;
      case "finish":
        return `${step.skip ? "跳过" : "结束"} · ${step.reason}`;
      case "signal":
        return `等消息「${step.channel}」`;
      case "remember":
        return `${step.value ? "记下" : "读取"}「${step.key}」`;
    }
  }
  function describe(step: FlowStep | FlowAction): string {
    return [
      step.title,
      action(step),
      "from" in step && step.from?.length && `带上 ${step.from.map(field).join("、")}`,
      step.retries && `重试 ${step.retries} 次`,
      step.retries && step.intervalMs && `每次间隔 ${step.intervalMs / 1000} 秒`,
      step.timeoutMs && `${step.timeoutMs / 1000} 秒超时`,
      "onFailure" in step && step.onFailure && `失败去「${title(step.onFailure)}」`,
      "next" in step && step.next && `接着做「${title(step.next)}」`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return [
    d.title,
    describeTrigger(d.trigger),
    // Runs started by someone else's text are capped the same way.
    `${permissionLabel[d.permission === "all" && ["issue", "pull", "hook"].includes(d.trigger.kind) ? "edit" : d.permission]} · 最多同时跑 ${d.concurrency} 个 · AI 会使用额度`,
    ...d.steps.map((s, i) => `${i + 1}. ${describe(s)}`),
    d.cleanup && `结束时清理 · ${describe(d.cleanup)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

type Call = Extract<
  AppCall,
  {
    name:
      | "list_flows"
      | "read_flow"
      | "write_flow"
      | "edit_flow"
      | "run_flow"
      | "stop_flow"
      | "retry_flow";
  }
>;
export async function flowAction(
  api: Handlers<typeof FlowsApi>,
  call: Call,
  { task, guard, ask }: ActionScope,
) {
  const { projectDir } = task;
  const list = async () => {
    const result = await api.list({});
    guard();
    return result.flows.filter((f) => f.projectDir === projectDir).map((f) => Flow.parse(f));
  };
  const flows = await list();
  if (call.name === "list_flows")
    return listPage(
      flows.map(({ flowId, definition, revision, enabled }) => ({
        flowId,
        title: definition.title,
        revision,
        enabled,
      })),
      call.args.offset,
      call.args.part,
    );
  const args = call.args;
  const flow = "flowId" in args ? flows.find((f) => f.flowId === args.flowId) : undefined;
  if (("flowId" in args && !flow) || ("revision" in args && flow?.revision !== args.revision))
    refuse(stale);
  const run =
    "runId" in args && args.runId
      ? FlowRun.parse(await api.read({ runId: args.runId }))
      : undefined;
  if (run && run.flowId !== flow?.flowId) refuse(stale);
  if (call.name === "read_flow" && flow) {
    const { flowId, definition, revision, enabled } = flow;
    return untrusted(
      run
        ? { state: run.state, receipts: run.receipts, reason: run.reason }
        : { definition, revision, enabled, ...(await api.history({ flowId })) },
      call.args.offset,
    );
  }
  const writing = call.name === "write_flow" || call.name === "edit_flow";
  const definition = writing ? structuredClone(call.args.definition) : flow?.definition;
  if (!definition) refuse(stale);
  if (call.name === "run_flow" && definition.trigger.kind === "hook")
    refuse("请用发送方投递签名请求。");
  if (call.name === "run_flow" && !flow?.enabled) refuse("工作流已停用，请先在自动页启用。");
  if (definition.agentId === "current") definition.agentId = task.agentId;
  if (call.name !== "stop_flow") appPermission(task.permission, definition.permission);
  const retry =
    call.name === "retry_flow"
      ? [...definition.steps, definition.cleanup].find((s) => s?.id === call.args.stepId)
      : undefined;
  if (call.name === "retry_flow" && !retry) refuse(stale);
  const message =
    call.name === "stop_flow"
      ? "停下这次工作流"
      : retry
        ? `从「${retry.title}」再来，后面的操作可能重复`
        : writing
          ? flow
            ? "修改工作流"
            : "写一个工作流"
          : "开始工作流";
  await ask({
    title: message,
    detail: [
      projectDir,
      run && new Date(run.startedAt).toLocaleString("zh-CN"),
      stepsForApproval(call.name === "stop_flow" && run ? run.flow.definition : definition, flows),
      call.name === "run_flow" &&
        Object.entries(call.args.input)
          .map(([key, v]) => `${key} · ${v}`)
          .join("\n"),
    ]
      .filter(Boolean)
      .join("\n"),
    external: true,
  });
  guard();
  if (writing) {
    const saved = await api.save({
      flowId: flow?.flowId,
      revision: flow?.revision ?? 0,
      definition,
      projectDir,
      enabled: flow?.enabled ?? true,
    });
    return { flowId: saved.flowId, revision: saved.revision, enabled: saved.enabled };
  }
  if (call.name === "stop_flow") return api.stop({ runId: call.args.runId });
  if (call.name === "run_flow") return api.start({ ...call.args, requestId: randomUUID() });
  if (call.name === "retry_flow") return api.retry({ ...call.args, requestId: randomUUID() });
  refuse(stale);
}
