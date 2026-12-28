// Version 1 is data only. References are names, never expressions or shell substitutions.
import { z } from "zod";
import { credential, ForgeScope } from "./forge.ts";
import { IssueFilter } from "./issues.ts";
import { Cadence, ConditionCommand } from "./schedules.ts";
import { id, text, time } from "./service.ts";
import { PermissionMode } from "./settings.ts";

const key = z
  .string()
  .regex(/^[\p{L}\p{N}_-]{1,80}$/u)
  .refine((s) => !["__proto__", "prototype", "constructor"].includes(s));
const stepId = key.refine((s) => !["input", "end"].includes(s));
const ref = z.string().regex(/^[\p{L}\p{N}_-]{1,80}\.[\p{L}\p{N}_-]{1,80}$/u);
const label = text.max(160);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const FlowValues = z.record(key, scalar);
export type FlowValues = z.infer<typeof FlowValues>;
const fields = z
  .record(key, z.enum(["string", "number", "boolean", "null"]))
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 60);
const path = z
  .string()
  .max(512)
  .regex(/^[\p{L}\p{N}_-]+(?:\.(?:[\p{L}\p{N}_-]+|\*)){0,20}$/u);
export const FlowHook = z.strictObject({
  kind: z.literal("hook"),
  header: z
    .string()
    .regex(/^[a-z0-9-]{1,80}$/i)
    .default("X-Hub-Signature-256"),
  prefix: z
    .string()
    .max(80)
    .regex(/^[!-~]*$/)
    .default("sha256="),
  encoding: z.enum(["hex", "base64"]).default("hex"),
  conditions: z
    .array(
      z.strictObject({
        path,
        op: z.enum(["equals", "not", "in", "prefix", "exists"]),
        value: z.string().max(4096).default(""),
      }),
    )
    .max(32)
    .default([]),
  fields: z
    .array(z.strictObject({ name: key, path, required: z.boolean().default(true) }))
    .max(60)
    .default([]),
  // If omitted, the raw signed bytes identify the event. A merge key is per object.
  eventPath: path.optional(),
  merge: z.strictObject({ path, seconds: z.int().min(10).max(3600) }).optional(),
});
export type FlowHook = z.infer<typeof FlowHook>;
export const FlowTrigger = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("manual") }),
  z.strictObject({
    kind: z.literal("schedule"),
    cadence: Cadence,
    catchUp: z.boolean().default(true),
  }),
  z.strictObject({
    kind: z.literal("issue"),
    filter: IssueFilter.omit({ projectDir: true }).default({}),
  }),
  z.strictObject({ kind: z.literal("pull"), scope: ForgeScope, label: label.optional() }),
  FlowHook,
]);
export type FlowTrigger = z.infer<typeof FlowTrigger>;
const duration = z.int().positive().max(31536000000);
const base = {
  id: stepId,
  title: label,
  retries: z.int().min(0).max(20).optional(),
  intervalMs: duration.optional(),
  timeoutMs: duration.optional(),
};
const ai = z.strictObject({
  ...base,
  kind: z.literal("ai"),
  prompt: text.max(120000),
  agentId: id.optional(),
  modelId: id.optional(),
  copy: z.boolean().optional(),
  output: fields.optional(),
  from: z.array(ref).max(60).optional(),
  quietMs: duration.optional(),
});
const command = z.strictObject({ ...base, kind: z.literal("command"), command: ConditionCommand });
const ask = z.strictObject({
  ...base,
  kind: z.literal("ask"),
  question: text.max(20000),
  category: label.optional(),
  choices: z
    .array(z.strictObject({ label, description: text.max(1024).optional() }))
    .min(1)
    .max(20)
    .optional(),
  link: z.url({ protocol: /^https?$/ }).optional(),
  requireAnswer: z.boolean().optional(),
  from: z.array(ref).max(60).optional(),
});
const wait = z
  .strictObject({
    ...base,
    kind: z.literal("wait"),
    forMs: duration.optional(),
    until: time.max(8640000000000000).optional(),
  })
  .refine((s) => (s.forMs === undefined) !== (s.until === undefined), "请选等多久或等到几点");
const checks = z.strictObject({
  ...base,
  kind: z.literal("checks"),
  scope: ForgeScope,
  number: z.union([z.int().positive(), ref]),
  until: z.enum(["passed", "merged", "closed"]).default("passed"),
});
const call = z.strictObject({
  ...base,
  kind: z.literal("call"),
  flowId: z.uuid(),
  from: z.array(ref).max(60).optional(),
});
const signal = z.strictObject({ ...base, kind: z.literal("signal"), channel: key });
const actions = [ai, command, ask, wait, checks, call, signal] as const;
export const FlowAction = z.discriminatedUnion("kind", actions);
export type FlowAction = z.infer<typeof FlowAction>;
const route = { next: key.optional(), onFailure: key.optional() };
export const FlowStep = z.discriminatedUnion("kind", [
  ai.safeExtend(route),
  command.safeExtend(route),
  ask.safeExtend(route),
  wait.safeExtend(route),
  checks.safeExtend(route),
  call.safeExtend(route),
  signal.safeExtend(route),
  z.strictObject({
    ...base,
    ...route,
    kind: z.literal("branch"),
    field: ref,
    equals: scalar,
    yes: key,
    no: key,
  }),
  z.strictObject({
    ...base,
    ...route,
    kind: z.literal("parallel"),
    actions: z.array(FlowAction).min(2).max(16),
  }),
  z.strictObject({ ...base, ...route, kind: z.literal("remember"), key, value: ref.optional() }),
  z.strictObject({
    ...base,
    kind: z.literal("finish"),
    reason: label,
    skip: z.boolean().optional(),
  }),
]);
export type FlowStep = z.infer<typeof FlowStep>;
const definition = z.strictObject({
  version: z.literal(1),
  title: label,
  agentId: id,
  permission: PermissionMode.default("ask"),
  trigger: FlowTrigger.default({ kind: "manual" }),
  concurrency: z.int().min(1).max(10).default(1),
  tags: z.array(label).max(20).default([]),
  steps: z.array(FlowStep).min(1).max(100),
  cleanup: z.discriminatedUnion("kind", [ai, command]).optional(),
});

export function flowOutputs(step: FlowAction | FlowStep): Record<string, string> {
  switch (step.kind) {
    case "ai":
      return step.output ?? { text: "string" };
    case "ask":
      return { choice: "string", answer: "string" };
    case "checks":
      return { number: "number", state: "string", checks: "string" };
    case "command":
      return { passed: "boolean" };
    case "signal":
    case "remember":
    case "call":
      return { value: "unknown" };
    case "branch":
      return { matched: "boolean" };
    default:
      return {};
  }
}
export function flowInputs(trigger: FlowTrigger) {
  return trigger.kind === "hook"
    ? trigger.fields.map((f) => f.name)
    : trigger.kind === "issue"
      ? ["key", "title", "author", "state", "scope"]
      : trigger.kind === "pull"
        ? ["number", "title", "author", "state"]
        : trigger.kind === "schedule"
          ? ["dueAt"]
          : undefined;
}
export const FlowDefinition = definition.superRefine((value, ctx) => {
  const { steps, cleanup, trigger } = value;
  const problem = (message: string) => ctx.addIssue({ code: "custom", message });
  if (credential.test(JSON.stringify(value))) problem("请去掉步骤里的密钥，在对应服务中单独设置");
  const ids = new Set<string>();
  const prior = new Map<string, string>();
  const inputs = flowInputs(trigger);
  if (
    trigger.kind === "hook" &&
    new Set(trigger.fields.map((f) => f.name)).size !== trigger.fields.length
  )
    problem("请给取出的资料起不同的名字");
  for (const [i, step] of [...steps, ...(cleanup ? [cleanup] : [])].entries()) {
    const group = step.kind === "parallel" ? [step, ...step.actions] : [step];
    for (const item of group) {
      if (ids.has(item.id)) problem("步骤编号不能重复");
      ids.add(item.id);
      if (item.kind === "ai" && item.output && Object.hasOwn(item.output, "error"))
        problem("error 用来记录失败原因，请换一个字段名");
      if (
        item.kind === "ask" &&
        item.choices &&
        new Set(item.choices.map((c) => c.label)).size !== item.choices.length
      )
        problem("请给选项起不同的名字");
      const refs =
        "from" in item
          ? (item.from ?? [])
          : item.kind === "branch"
            ? [item.field]
            : item.kind === "checks" && typeof item.number === "string"
              ? [item.number]
              : item.kind === "remember" && item.value
                ? [item.value]
                : [];
      if (
        "from" in item &&
        new Set(refs.map((name) => name.replace(".", "_"))).size !== refs.length
      )
        problem("带入的字段重名，请换一个名字");
      for (const name of refs) {
        if (item.kind === "call" && name.length > 80) problem("请缩短传入子流程的字段名");
        if (name.startsWith("input.")) {
          if (!key.safeParse(name.slice(6)).success || (inputs && !inputs.includes(name.slice(6))))
            problem("请选择启动时实际提供的字段");
          continue;
        }
        const type = prior.get(name);
        if (!type) problem("请选前面步骤实际返回的字段");
        else if (
          type !== "unknown" &&
          ((item.kind === "branch" &&
            type !== (item.equals === null ? "null" : typeof item.equals)) ||
            (item.kind === "checks" && type !== "number"))
        )
          problem("字段的类型不合适");
      }
    }
    for (const item of group) {
      for (const [name, type] of Object.entries(flowOutputs(item)))
        prior.set(`${item.id}.${name}`, type);
      prior.set(`${item.id}.error`, "string");
    }
    const targets = [
      ...("onFailure" in step ? [step.onFailure] : []),
      ...(step.kind === "branch" ? [step.yes, step.no] : "next" in step ? [step.next] : []),
    ];
    if (step.kind === "branch" && step.next) problem("分支请分别选择两种结果的下一步");
    for (const target of targets)
      if (target && target !== "end" && !steps.slice(i + 1).some((s) => s.id === target))
        problem("下一步只能是后面的步骤或结束");
  }
});
export type FlowDefinition = z.infer<typeof FlowDefinition>;
export function readFlowOutput(
  step: Extract<FlowAction, { kind: "ai" }>,
  answer: string,
): FlowValues | undefined {
  if (!step.output) return { text: answer };
  try {
    const values = FlowValues.parse(
      JSON.parse(answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")),
    );
    if (
      Object.keys(values).length === Object.keys(step.output).length &&
      Object.entries(step.output).every(
        ([key, type]) =>
          Object.hasOwn(values, key) &&
          (values[key] === null ? "null" : typeof values[key]) === type,
      )
    )
      return values;
  } catch {
    /* A malformed result is a failed step, never a truthy branch. */
  }
}
