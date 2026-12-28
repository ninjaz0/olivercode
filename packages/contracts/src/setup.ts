// Finding, installing and adding AI programs, and importing old conversations.
import { z } from "zod";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";

// Only choices are writable. Origin, availability and observation times come from the engine.
export const ModelChoice = z.strictObject({
  id: id.max(256),
  label: text.optional(),
  hidden: z.boolean().optional(),
  favorite: z.boolean().optional(),
});
export type ModelChoice = z.infer<typeof ModelChoice>;
export const SetupModel = ModelChoice.extend({
  name: z.string(),
  source: z.enum(["local", "manual"]),
  verification: z.enum(["reported", "selected", "pending", "stale"]),
  checkedAt: time.optional(),
  projectDir: id.optional(),
});
export type SetupModel = z.infer<typeof SetupModel>;
export const UpdatePreferences = z.strictObject({
  automatic: z.boolean().optional(),
  notify: z.boolean(),
  minutes: z.union([z.literal(5), z.literal(30), z.literal(60)]),
});
export type UpdatePreferences = z.infer<typeof UpdatePreferences>;
export const CatalogItem = z.object({
  registryVersions: z.array(id).optional(),
  sourceId: id,
  name: text,
  homepage: z.url(),
  command: id.optional(),
  version: id.optional(),
  platform: id.optional(),
  source: z.url().optional(),
  integrity: id.optional(),
  action: z.enum(["local", "install", "manual", "unsupported"]),
});
export type CatalogItem = z.infer<typeof CatalogItem>;
// Native names only. These values are never interpreted as command lines or file paths.
const vendorName = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N}._-]*$/u);
const skillName = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N}._:-]*$/u);
export const VendorPreferences = z.strictObject({
  disabledTools: z.array(vendorName).optional(),
  disabledServers: z.array(vendorName).optional(),
  disabledSkills: z.array(skillName).optional(),
  chrome: z.boolean().optional(),
  agent: vendorName.optional(),
});
export type VendorPreferences = z.infer<typeof VendorPreferences>;
const preferences = {
  vendor: VendorPreferences.optional(),
  color: z.enum(["blue", "green", "orange", "purple", "gray"]).optional(),
  timeoutSeconds: z.int().min(5).max(600).optional(),
  loginMethod: id.optional(),
};
export const SetupAgent = z.object({
  registryVersions: z.array(id).optional(),
  ...preferences,
  agentId: id,
  name: z.string(),
  source: z.enum(["builtin", "custom"]),
  enabled: z.boolean(),
  state: z.enum(["checking", "ready", "missing", "outdated", "broken"]),
  version: z.string().optional(),
  latestVersion: z.string().optional(),
  minimumVersion: z.string().optional(),
  path: z.string().optional(),
  pathChosen: z.boolean().default(false),
  args: z.array(z.string()).default([]),
  // agentId identifies an instance for its lifetime. A second login never reuses it.
  driverId: id.optional(),
  loginGroupId: id.optional(),
  loginScope: z.enum(["shared", "separate", "unknown"]).optional(),
  configDir: id.optional(),
  canIsolate: z.boolean().optional(),
  removable: z.boolean().optional(),
  argumentTarget: z.enum(["adapter", "cli"]).optional(),
  argumentIssue: id.optional(),
  models: z.array(SetupModel).optional(),
  defaultModelId: id.optional(),
  fallbackModelId: id.optional(),
  storage: z.enum(["encrypted", "memory", "migration_pending", "missing"]).optional(),
  missingEnv: z.array(id).optional(),
  update: z
    .object({
      checkedAt: time,
      source: z.url().optional(),
      command: id.optional(),
      owner: z.enum(["vendor", "registry", "unknown"]),
      state: z.enum(["available", "current", "unknown", "failed"]),
      canUpdate: z.boolean(),
    })
    .optional(),
  // Names only. Values stay in the service.
  envNames: z.array(id).default([]),
  // terminal.login can open this AI's own sign-in.
  terminalLogin: z.boolean().default(false),
});
export type SetupAgent = z.infer<typeof SetupAgent>;
export const ImportItem = z.object({
  importId: id,
  agentId: id,
  projectDir: id,
  conversations: time,
  lastAt: time,
  suggested: z.boolean(),
});
export type ImportItem = z.infer<typeof ImportItem>;
const agent = z.strictObject({ agentId: id });
const run = z.strictObject({ runId: id, agentId: id, planId: id.optional() });
export const InstallProgress = z.object({
  type: z.literal("install"),
  runId: id,
  agentId: id,
  phase: z.enum(["starting", "downloading", "installing", "done", "failed", "cancelled"]),
  percent: z.number().min(0).max(100).optional(),
  line: z.string().optional(),
  code: z.string().optional(),
});
export type InstallProgress = z.infer<typeof InstallProgress>;
const status = z.object({
  agents: z.array(SetupAgent),
  updates: UpdatePreferences.optional(),
  permissionCeiling: z.enum(["ask", "edit", "auto", "all"]).optional(),
  // Reopen a page while an installer is running and keep the cancel button.
  installs: z.array(InstallProgress).optional(),
});
export const SetupApi = {
  methods: {
    // Read-only host policy. Does not discover or execute any program.
    policy: { input: none, output: status.pick({ permissionCeiling: true }) },
    status: { input: none, output: status },
    refresh: { input: none, output: status },
    catalog: {
      input: z.strictObject({
        source: z.enum(["vendors", "registry"]),
        query: z.string().optional(),
      }),
      output: z.object({ items: z.array(CatalogItem) }),
    },
    // Directories and group identities are assigned by the service. No copying of variables.
    addAccount: {
      input: z.strictObject({ driverId: id, name: text, shareWith: id.optional() }),
      output: SetupAgent,
    },
    loginImpact: {
      input: agent,
      output: z.object({
        agentIds: z.array(id),
        tasks: z.array(z.object({ taskId: id, title: z.string(), busy: z.boolean() })),
      }),
    },
    testModel: { input: agent.extend({ modelId: id.max(256) }), output: SetupAgent },
    checkUpdates: {
      input: z.strictObject({ agentId: id.optional() }),
      output: status,
    },
    updatePreferences: { input: UpdatePreferences, output: UpdatePreferences },
    // What `install` would run, for "看看会运行什么".
    installPlan: {
      input: agent.extend({ planId: id.optional(), version: id.optional() }),
      output: z.object({
        command: z.string(),
        source: z.url(),
        note: z.string().optional(),
        planId: id.optional(),
        version: id.optional(),
        integrity: id.optional(),
        platform: id.optional(),
        launch: id.optional(),
        name: text.optional(),
      }),
    },
    install: { input: run, output: done },
    cancelInstall: { input: z.strictObject({ runId: id }), output: done },
    configure: {
      input: z.strictObject({
        agentId: id,
        ...preferences,
        reset: z.boolean().optional(),
        enabled: z.boolean().optional(),
        name: text.optional(),
        // Array order is display order. null restores the program's own default.
        models: z.array(ModelChoice).max(1000).optional(),
        defaultModelId: id.nullable().optional(),
        fallbackModelId: id.nullable().optional(),
        // null goes back to the detected program.
        path: id.nullable().optional(),
        args: z.array(z.string()).optional(),
        // null removes one variable.
        env: z.record(id, z.string().nullable()).optional(),
      }),
      output: SetupAgent,
    },
    addCustom: {
      input: z.strictObject({
        name: text,
        command: id,
        args: z.array(z.string()).default([]),
        env: z.record(id, z.string()).default({}),
      }),
      output: SetupAgent,
    },
    removeCustom: { input: agent.extend({ removeVersion: id.optional() }), output: done },
    test: {
      input: agent.extend({
        // A draft can be probed without first saving or enabling it.
        command: id.optional(),
        args: z.array(z.string()).optional(),
      }),
      output: z.object({ ok: z.boolean(), code: z.string().optional() }),
    },
    // Reads other programs' history. Only after the user asks for it.
    importScan: { input: none, output: z.object({ items: z.array(ImportItem) }) },
    importRun: {
      input: z.strictObject({ importIds: z.array(id).min(1) }),
      output: z.object({ imported: time, skipped: time }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("agent"), agent: SetupAgent }),
    InstallProgress,
  ]),
} satisfies ServiceDef;
