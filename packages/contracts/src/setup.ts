// Finding, installing and adding AI programs, and importing old conversations.
import { z } from "zod";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";

export const SetupAgent = z.object({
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
const run = z.strictObject({ runId: id, agentId: id });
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
  // Reopen a page while an installer is running and keep the cancel button.
  installs: z.array(InstallProgress).optional(),
});
export const SetupApi = {
  methods: {
    status: { input: none, output: status },
    refresh: { input: none, output: status },
    // What `install` would run, for "看看会运行什么".
    installPlan: {
      input: agent,
      output: z.object({ command: z.string(), source: z.url(), note: z.string().optional() }),
    },
    install: { input: run, output: done },
    cancelInstall: { input: z.strictObject({ runId: id }), output: done },
    configure: {
      input: z.strictObject({
        agentId: id,
        enabled: z.boolean().optional(),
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
    removeCustom: { input: agent, output: done },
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
