// Terminals the user opens. Agents never write to these.
import { z } from "zod";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";

export const ShellId = z.enum([
  "powershell",
  "pwsh",
  "cmd",
  "git-bash",
  "wsl",
  "zsh",
  "bash",
  "fish",
  "sh",
]);
export type ShellId = z.infer<typeof ShellId>;
export const ActionIcon = z.enum(["term", "web", "check", "cube", "reload", "tool", "spark"]);
export const ActionSource = z.strictObject({
  file: z.enum([".olivercode.json", "t3.json", "package.json"]),
  key: id.max(120),
});
export const actionOptions = {
  icon: ActionIcon.optional(),
  previewUrl: z.url().max(2048).optional(),
  stopOnSettle: z.boolean().optional(),
  // A reference, never a grant to execute the project file.
  source: ActionSource.optional(),
};
// Apply at the write boundary, not when reading older projects. Never put
// a recognized credential into task events, saved commands or AI references.
export function terminalSecret(value: string) {
  return /(?:\b(?:Bearer|Basic)\s+[\w./+=-]{6,}|(?:password|passwd|token|secret|cookie|authorization|api[-_ ]?key|密码|密钥|验证码|令牌|私钥)["']?(?:\s*[:=：]\s*\S|[ \t]+\S)|[?&#](?:code|key|session|signature)=|PRIVATE KEY|sk-[\w-]{10,}|gh[pousr]_[\w-]{10,}|:\/\/[^/\s]+@)/iu.test(
    value,
  );
}
export function canSaveAction(action: {
  name: string;
  command: string;
  previewUrl?: string;
  source?: { key: string };
}) {
  return [action.name, action.command, action.previewUrl, action.source?.key].every(
    (value) => !value || !terminalSecret(value),
  );
}
export const TerminalAction = z
  .strictObject({
    actionId: id,
    name: text,
    command: text,
    openPreview: z.boolean(),
    ...actionOptions,
  })
  .refine(canSaveAction);
export type TerminalAction = z.infer<typeof TerminalAction>;
export const ActionPlan = z.object({
  planId: id,
  workDir: id,
  action: TerminalAction,
  // The script bodies npm would run, including pre/post hooks.
  scripts: z.array(z.object({ name: id, command: id })).optional(),
});
export type ActionPlan = z.infer<typeof ActionPlan>;
export const LocalService = z.object({
  port: z.int().min(1).max(65535),
  url: z.url().optional(),
  source: z.enum(["output", "action", "listener"]),
  state: z.enum(["listening", "unconfirmed"]),
  owned: z.boolean(),
  // Only dedicated actions can be stopped. The service rechecks before closing that PTY.
  stopId: id.optional(),
});
export type LocalService = z.infer<typeof LocalService>;
export const TerminalInfo = z.object({
  terminalId: id,
  // A fresh instance for every process, even when the same tab ID is reused.
  instance: id.optional(),
  projectDir: id,
  taskId: id.optional(),
  loginAgentId: id.optional(),
  shellId: ShellId.optional(),
  actionId: id.optional(),
  stopOnSettle: z.boolean().optional(),
  title: z.string(),
  command: z.string().optional(),
  running: z.boolean(),
  exitCode: z.int().optional(),
  startedAt: time,
  urls: z.array(z.url()).default([]),
  services: z.array(LocalService).optional(),
});
export type TerminalInfo = z.infer<typeof TerminalInfo>;
const size = { cols: z.int().min(2).max(1000), rows: z.int().min(1).max(1000) };
const session = { terminalId: id, instance: id.optional() };
// projectDir is the existing wire name for the task's actual working directory.
const task = { taskId: id, projectDir: id };
const history = z.object({ enabled: z.boolean(), text: z.string(), updatedAt: time.optional() });
export const TerminalApi = {
  methods: {
    shells: { input: none, output: z.object({ shells: z.array(ShellId) }) },
    create: {
      input: z.strictObject({
        terminalId: id,
        projectDir: id,
        taskId: id.optional(),
        title: z.string().optional(),
        shellId: ShellId.optional(),
        command: z.string().optional(),
        ...size,
      }),
      output: TerminalInfo,
    },
    candidates: {
      input: z.strictObject(task),
      output: z.object({ actions: z.array(TerminalAction), invalid: z.boolean() }),
    },
    planAction: {
      input: z.strictObject({ ...task, actionId: id }),
      output: ActionPlan,
    },
    // Single use. No executable text, directory, shell or extra arguments from the page.
    runAction: {
      input: z.strictObject({ terminalId: id, planId: id, ...size }),
      output: TerminalInfo,
    },
    stopService: {
      input: z.strictObject({ terminalId: id, instance: id, stopId: id }),
      output: done,
    },
    history: { input: z.strictObject(task), output: history },
    keepHistory: { input: z.strictObject({ ...task, enabled: z.boolean() }), output: done },
    // The service picks the program and arguments. The page only names the AI.
    login: {
      input: z.strictObject({ terminalId: id, agentId: id, ...size }),
      output: TerminalInfo,
    },
    input: { input: z.strictObject({ ...session, data: z.string() }), output: done },
    resize: { input: z.strictObject({ ...session, ...size }), output: done },
    close: { input: z.strictObject(session), output: done },
    list: {
      input: z.strictObject({ projectDir: id.optional() }),
      output: z.object({ terminals: z.array(TerminalInfo) }),
    },
    replay: {
      input: z.strictObject({ ...session, after: time.optional() }),
      // Login windows only return data and seq. Their prefix is read once.
      output: z.object({
        data: z.string(),
        seq: time,
        instance: id.optional(),
        kind: z.enum(["snapshot", "delta", "replaced"]).optional(),
      }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("output"), ...session, seq: time, data: z.string() }),
    z.object({ type: z.literal("terminal"), terminal: TerminalInfo }),
    z.object({ type: z.literal("closed"), ...session }),
  ]),
} satisfies ServiceDef;
