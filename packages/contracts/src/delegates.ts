// A helper is a normal task. Its taskId identifies the child, never the caller.
import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export const ChildLink = z.strictObject({
  parentTaskId: id,
  parentTurnId: id,
  rootTaskId: id,
  requestId: id,
  depth: z.int().positive(),
  copy: z.boolean(),
});
export type ChildLink = z.infer<typeof ChildLink>;

// Summary reported by the adapter. Native identifiers never address engine tasks.
export const NativeHelper = z.strictObject({
  sessionId: id.max(512),
  childId: id.max(256),
  title: id.max(160),
  state: z.enum(["running", "completed", "failed", "stopped", "unknown"]),
  detail: z.string().max(1000).optional(),
});
export type NativeHelper = z.infer<typeof NativeHelper>;

// Closed list of local operations eligible for a persistent grant.
export const ToolScope = z.strictObject({
  projectDir: id,
  agentId: id,
  tool: z.literal("delegate"),
  targetAgentId: id,
  modelId: id.optional(),
  copy: z.boolean(),
});
export type ToolScope = z.infer<typeof ToolScope>;
export const ToolGrant = ToolScope.extend({ grantId: id, createdAt: time });
export type ToolGrant = z.infer<typeof ToolGrant>;
export const DelegatesApi = {
  methods: {
    grants: { input: none, output: z.array(ToolGrant) },
    revoke: { input: z.strictObject({ grantId: id }), output: done },
  },
  events: z.strictObject({ type: z.literal("changed") }),
} satisfies ServiceDef;
