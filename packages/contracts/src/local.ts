import { z } from "zod";
import { PermissionMode } from "./project-settings.ts";
import { id, none, type ServiceDef, time } from "./service.ts";
import { SetupApi } from "./setup.ts";

// Only presentation preferences can be forced. Capability switches can only remove access.
const preferences = z.strictObject({
  theme: z.enum(["light", "dark", "system"]).optional(),
  textSize: z.enum(["small", "normal", "large"]).optional(),
  motion: z.enum(["off", "fast", "normal"]).optional(),
});
export const ManagedFeature = z.enum([
  "network",
  "browserImport",
  "tunnel",
  "layoutScripts",
  "remote",
  "mcp",
  "telemetry",
  "previewUpdates",
]);
export type ManagedFeature = z.infer<typeof ManagedFeature>;
const agentField = SetupApi.methods.configure.input.omit({ agentId: true, reset: true }).keyof();
export type ManagedAgentField = z.infer<typeof agentField>;
export const ManagedPolicy = z.strictObject({
  schema: z.literal(1),
  revision: z.int().positive(),
  support: z.string().trim().min(1).max(300).optional(),
  expiresAt: time.optional(),
  defaults: preferences.optional(),
  locked: preferences.optional(),
  permissionCeiling: PermissionMode.optional(),
  clients: z.array(z.enum(["desktop", "cli", "remote"])).optional(),
  agents: z.array(id.max(120)).optional(),
  lockedAgents: z.array(id.max(120)).optional(),
  lockedAgentFields: z.record(id.max(120), z.array(agentField).min(1)).optional(),
  disabled: z.array(ManagedFeature).optional(),
});
export type ManagedPolicy = z.infer<typeof ManagedPolicy>;
export function agentLocks(policy: ManagedPolicy | undefined, id: string): ManagedAgentField[] {
  if (policy?.lockedAgents?.includes(id)) return agentField.options;
  const byAgent = policy?.lockedAgentFields;
  return byAgent && Object.hasOwn(byAgent, id) ? (byAgent[id] ?? []) : [];
}
export const EffectivePolicy = z.strictObject({
  source: z.enum(["none", "file", "registry", "profile", "cache", "remote"]),
  path: id,
  policy: ManagedPolicy.optional(),
});
export type EffectivePolicy = z.infer<typeof EffectivePolicy>;

export const BackgroundAction = z.enum([
  "install",
  "repair",
  "restart",
  "stop",
  "remove",
  "uninstall",
]);
export type BackgroundAction = z.infer<typeof BackgroundAction>;
export const BackgroundStatus = z.strictObject({
  platform: z.enum(["win32", "darwin", "linux"]),
  installed: z.boolean(),
  paused: z.boolean().optional(),
  running: z.boolean(),
  available: z.boolean(),
  version: id,
  name: id,
  location: id,
});
export type BackgroundStatus = z.infer<typeof BackgroundStatus>;
export const BackgroundPlan = z.strictObject({
  planId: z.uuid(),
  action: BackgroundAction,
  status: BackgroundStatus,
  steps: z.array(id),
});
export type BackgroundPlan = z.infer<typeof BackgroundPlan>;

const record = z.strictObject({
  seq: time,
  at: time,
  operation: id,
  elapsed: time,
  error: z
    .string()
    .regex(/^[a-z][a-z_0-9]{0,63}$/)
    .optional(),
});
export const LocalDiagnostics = z.strictObject({
  records: z.array(record),
  failures: z.array(record),
  slow: z.array(z.strictObject({ operation: id, count: time, maximum: time, average: time })),
  samples: z.array(z.strictObject({ at: time, cpu: z.number().nonnegative(), memory: time })),
});
export type LocalDiagnostics = z.infer<typeof LocalDiagnostics>;
export const LocalApi = {
  methods: {
    policy: { input: none, output: EffectivePolicy },
    diagnostics: { input: none, output: LocalDiagnostics },
    backup: { input: none, output: z.strictObject({ backupId: z.uuid() }) },
    status: { input: none, output: BackgroundStatus },
    plan: { input: z.strictObject({ action: BackgroundAction }), output: BackgroundPlan },
    apply: { input: z.strictObject({ planId: z.uuid() }), output: BackgroundStatus },
  },
  events: z.never(),
} satisfies ServiceDef;
