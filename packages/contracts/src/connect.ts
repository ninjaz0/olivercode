import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

const label = id.max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const word = id.max(2048).regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
const name = id.max(128).regex(/^[a-z_][a-z0-9_-]*$/i);
const field = z.strictObject({
  name,
  // Absent means a private value in this server's vault namespace.
  variable: name.optional(),
});
const oauth = z.strictObject({
  issuer: word,
  authorize: word,
  token: word,
  clientId: label,
  scope: word.optional(),
});
export const ConnectDraft = z.strictObject({
  name: label,
  note: z.string().max(180),
  fields: z.array(field).max(24),
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("local"), command: word, args: z.array(word).max(64) }),
    z.strictObject({ kind: z.literal("url"), url: word, oauth: oauth.optional() }),
  ]),
  start: z.enum(["onDemand", "session"]),
  remind: z.boolean(),
});
export type ConnectDraft = z.infer<typeof ConnectDraft>;

export const ConnectContext = z.strictObject({
  projectDir: id.optional(),
  taskId: id.optional(),
});
export type ConnectContext = z.infer<typeof ConnectContext>;
export const ConnectSwitch = z.enum(["inherit", "on", "off"]);
export type ConnectSwitch = z.infer<typeof ConnectSwitch>;
const setting = { choice: ConnectSwitch, enabled: z.boolean() };
const key = z.strictObject({ serverId: id, version: id });
const definition = z.strictObject({
  name: label.max(128),
  description: z.string().max(4096),
  schema: z.string().max(24 * 1024),
  app: z.boolean(),
});
export type ConnectTool = z.infer<typeof definition>;
export const ConnectServer = key.extend({
  ...setting,
  draft: ConnectDraft,
  storage: z.enum(["none", "encrypted", "memory", "missing"]),
  login: z.enum(["none", "required", "waiting", "signedIn", "expired", "revoked", "failed"]),
  tools: z.array(definition.extend(setting)),
  changed: z.boolean(),
  skipped: z.int().nonnegative().optional(),
  loginSite: word.optional(),
  needsClient: z.boolean().optional(),
});
export type ConnectServer = z.infer<typeof ConnectServer>;
const preview = z.strictObject({
  planId: id,
  draft: ConnectDraft,
  executable: id.optional(),
  expiresAt: time,
});
export type ConnectPreview = z.infer<typeof preview>;
const candidate = z.strictObject({
  source: label,
  draft: ConnectDraft,
  incomplete: z.boolean(),
  privateNames: z.array(name).optional(),
});
export type ConnectCandidate = z.infer<typeof candidate>;
const preferences = z.strictObject({
  menu: z.boolean(),
  priority: z.enum(["project", "plugin"]),
  scanHome: z.boolean(),
});
export type ConnectPreferences = z.infer<typeof preferences>;
export const SkillDescriptor = z.strictObject({
  ...setting,
  skillId: id,
  name: label,
  source: id,
  kind: z.enum(["project", "personal", "plugin", "added", "command"]),
  control: z.enum(["menu", "disabled"]),
  command: id.optional(),
  preferred: z.boolean(),
});
export type SkillDescriptor = z.infer<typeof SkillDescriptor>;
export const ConnectStatus = z.strictObject({
  servers: z.array(ConnectServer),
  preferences,
  builtins: z.array(z.strictObject({ name: id, ...setting })),
  injectable: z.boolean().optional(),
});
export type ConnectStatus = z.infer<typeof ConnectStatus>;
export const ConnectChange = z.strictObject({
  context: ConnectContext,
  choice: ConnectSwitch,
  target: z.discriminatedUnion("kind", [
    key.extend({ kind: z.literal("server"), tool: id.optional() }),
    z.strictObject({ kind: z.literal("skill"), name: label }),
    z.strictObject({ kind: z.literal("builtin"), name: id }),
  ]),
});
export type ConnectChange = z.infer<typeof ConnectChange>;

// Stored in the private task database, outside transcript and event bodies.
export const WidgetData = z.record(z.string(), z.json());
export type WidgetData = z.infer<typeof WidgetData>;
export interface ToolDocument {
  taskId: string;
  turnId: string;
  serverId: string;
  html: string;
  tool: string;
  server: string;
  initial: string;
  structuredContent?: WidgetData;
  input: string;
}
export const ToolRpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
export const ToolArguments = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.json()).default({}),
});
const appKey = z.strictObject({ taskId: id, turnId: id, appRef: z.uuid() });
export const ConnectApi = {
  methods: {
    status: { input: ConnectContext, output: ConnectStatus },
    discover: { input: none, output: z.array(candidate) },
    preview: {
      input: z.strictObject({ draft: ConnectDraft, replace: key.optional() }),
      output: preview,
    },
    // One-use, versioned preview. No value is echoed or included in an event.
    save: {
      input: z.strictObject({
        planId: id,
        values: z.array(z.strictObject({ name, value: id.max(4096) })).max(24),
      }),
      output: key,
    },
    remove: { input: key, output: done },
    probe: {
      input: key,
      output: z.strictObject({
        reviewId: id,
        tools: z.array(definition),
        skipped: z.int().nonnegative().optional(),
      }),
    },
    cancelProbe: { input: key, output: done },
    accept: { input: key.extend({ reviewId: id }), output: done },
    change: { input: ConnectChange, output: done },
    preferences: { input: preferences, output: done },
    // The main process opens and strips the short-lived browser URL before replying to the page.
    login: {
      input: key.extend({ clientId: label.optional(), expectedSite: word.optional() }),
      output: z.strictObject({ browser: id.optional() }),
    },
    logout: { input: key, output: done },
    // The host replaces the document with a one-use, sandboxed subframe URL.
    showApp: {
      input: appKey.extend({ dark: z.boolean() }),
      output: z.strictObject({
        document: z
          .string()
          .max(512 * 1024)
          .optional(),
        url: id.optional(),
        live: z.boolean().optional(),
        tool: z.string().optional(),
        server: z.string().optional(),
        initial: z.string().optional(),
        structuredContent: WidgetData.optional(),
        input: z.string().optional(),
      }),
    },
    appLive: { input: appKey, output: z.strictObject({ live: z.boolean() }) },
    appAction: {
      input: appKey.extend({ tool: id, args: z.record(z.string(), z.json()) }),
      output: z.strictObject({
        text: z.string(),
        isError: z.boolean(),
        structuredContent: WidgetData.optional(),
      }),
    },
    skills: {
      input: ConnectContext.extend({ menuOnly: z.boolean().optional() }),
      output: z.array(SkillDescriptor),
    },
    expand: {
      input: z.strictObject({ context: ConnectContext, skillId: id }),
      output: z.strictObject({ text: id.max(65536) }),
    },
    addFolder: { input: z.strictObject({ folder: id }), output: done },
  },
  events: z.strictObject({ type: z.literal("changed") }),
} satisfies ServiceDef;

// 第三批。单独签发给外部用户，不能充当运行中的任务，也不登记为桌面或 MCP 入口。
export const OutsideGrant = z.strictObject({
  grantId: id,
  userId: id,
  projects: z.array(id).min(1),
  ceiling: z.enum(["read", "ask"]),
  expiresAt: time,
  revokedAt: time.optional(),
});
export const OutsideRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("launch"), commandId: id, projectDir: id, text: id }),
  z.strictObject({ action: z.literal("stop"), commandId: id, taskId: id }),
  z.strictObject({ action: z.literal("receipt"), commandId: id }),
  z.strictObject({ action: z.literal("events"), taskId: id, after: time }),
]);
