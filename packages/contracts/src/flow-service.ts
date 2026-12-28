import { z } from "zod";
import { FlowDefinition, FlowValues } from "./flows.ts";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";

const uid = z.uuid();
const revision = z.int().positive();
const target = { flowId: uid, revision };
const one = z.strictObject({ flowId: uid });
export const Flow = z.object({
  ...target,
  projectDir: id,
  definition: FlowDefinition,
  enabled: z.boolean(),
  nextAt: time.optional(),
  problem: id.optional(),
});
export type Flow = z.infer<typeof Flow>;

export const FlowReceipt = z.object({
  stepId: id,
  token: uid,
  attempt: revision,
  startedAt: time,
  endedAt: time.optional(),
  deadline: time.optional(),
  wakeAt: time.optional(),
  state: z.enum([
    "ready",
    "sleep",
    "ask",
    "approved",
    "sent",
    "unknown",
    "done",
    "failed",
    "cancelled",
  ]),
  folderId: id.optional(),
  taskId: uid.optional(),
  turnId: id.optional(),
  childId: uid.optional(),
  result: FlowValues.optional(),
  error: id.optional(),
  author: z.literal("user").optional(),
  answeredAt: time.optional(),
});
export type FlowReceipt = z.infer<typeof FlowReceipt>;
export const FlowSummary = z.object({
  ...target,
  runId: uid,
  parentId: uid.optional(),
  title: id,
  tags: z.array(id),
  startedAt: time,
  endedAt: time.optional(),
  state: z.enum(["queued", "running", "waiting", "done", "failed", "stopped", "skipped"]),
  source: z.enum(["manual", "schedule", "issue", "pull", "hook", "call", "retry"]),
  subject: id.optional(),
  reason: id.optional(),
  current: id.optional(),
  progress: z.record(id, FlowReceipt.shape.state).optional(),
  retryOf: uid.optional(),
});
export type FlowSummary = z.infer<typeof FlowSummary>;
export const FlowRun = FlowSummary.extend({
  flow: Flow,
  input: FlowValues,
  receipts: z.array(FlowReceipt),
  // A run pins all descendants before its first step, including calls it hasn't reached yet.
  versions: z.record(uid, revision),
  ending: z.enum(["done", "failed", "stopped", "skipped"]).optional(),
});
export type FlowRun = z.infer<typeof FlowRun>;
export const FlowPending = z.object({
  runId: uid,
  title: id,
  projectDir: id,
  stepId: id,
  token: uid,
  label: id,
  category: id.optional(),
  deadline: time.optional(),
  taskId: uid.optional(),
});
export type FlowPending = z.infer<typeof FlowPending>;
export const FlowDelivery = z.object({
  deliveryId: time.optional(),
  at: time,
  status: z.enum(["received", "merged", "filtered", "duplicate", "rejected", "started"]),
  reason: id.optional(),
  until: time.optional(),
  runId: uid.optional(),
});
export type FlowDelivery = z.infer<typeof FlowDelivery>;
const run = z.strictObject({ runId: uid });
const hookStatus = z.object({
  url: id.optional(),
  storage: z.enum(["encrypted", "memory"]).optional(),
  problem: id.optional(),
  deliveries: z.array(FlowDelivery),
});
const preferences = z.strictObject({ enabled: z.boolean(), skipped: z.int().min(0).max(1000) });
export const FlowsApi = {
  methods: {
    list: {
      input: none,
      output: z.object({ flows: z.array(Flow), recent: z.array(FlowSummary), preferences }),
    },
    preferences: { input: preferences, output: done },
    save: {
      input: z.strictObject({
        flowId: uid.optional(),
        revision: time,
        projectDir: id,
        definition: FlowDefinition,
        enabled: z.boolean().default(true),
      }),
      output: Flow,
    },
    remove: { input: z.strictObject(target), output: done },
    start: {
      input: z.strictObject({ ...target, requestId: uid, input: FlowValues.default({}) }),
      output: FlowSummary,
    },
    stop: { input: run, output: done },
    retry: {
      input: z.strictObject({ runId: uid, stepId: id, requestId: uid, revision }),
      output: FlowSummary,
    },
    history: { input: one, output: z.object({ runs: z.array(FlowSummary) }) },
    read: { input: run, output: FlowRun },
    rename: {
      input: z.strictObject({
        runId: uid,
        title: text.max(160),
        tags: z.array(text.max(160)).max(20),
      }),
      output: done,
    },
    pending: { input: none, output: z.object({ items: z.array(FlowPending) }) },
    answer: {
      input: z.strictObject({
        runId: uid,
        token: uid,
        action: z.enum(["continue", "stop", "retry", "done"]),
        choice: id.optional(),
        answer: z.string().max(120000).optional(),
        // `remember` comes from the native confirmation, never from the page.
        command: z
          .strictObject({ projectDir: id, command: id, remember: z.boolean().optional() })
          .optional(),
      }),
      output: done,
    },
    signal: {
      input: z.strictObject({
        flowId: uid,
        runId: uid.optional(),
        channel: id.max(80),
        value: text.max(120000),
        broadcast: z.boolean().default(false),
      }),
      output: done,
    },
    hook: { input: one, output: hookStatus },
    configure: {
      input: z.strictObject({
        ...target,
        secret: id.max(4096).optional(),
        rotate: z.boolean().default(false),
      }),
      output: hookStatus,
    },
  },
  events: z.strictObject({ type: z.literal("flows") }),
} satisfies ServiceDef;

export function flowStep(run: FlowRun, id: string) {
  for (const step of run.flow.definition.steps) {
    if (step.id === id) return step;
    if (step.kind === "parallel") {
      const found = step.actions.find((a) => a.id === id);
      if (found) return found;
    }
  }
  if (run.flow.definition.cleanup?.id === id) return run.flow.definition.cleanup;
}
export function flowValue(run: FlowRun, ref: string) {
  const [source, field] = ref.split(".");
  if (!field) return;
  const receipt = run.receipts.findLast((r) => r.stepId === source);
  if (field === "error" && receipt?.error) return receipt.error;
  const values = source === "input" ? run.input : receipt?.result;
  return values && Object.hasOwn(values, field) ? values[field] : undefined;
}
