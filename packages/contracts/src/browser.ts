// The renderer owns placement. Only the desktop owns sessions, live views and control.
import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export const BrowserAccess = z.union([
  z.enum(["off", "ask", "local"]),
  z.boolean().transform((v) => (v ? ("ask" as const) : ("off" as const))),
]);
export type BrowserAccess = z.infer<typeof BrowserAccess>;
export const BrowserPrompt = z.strictObject({
  id: z.uuid(),
  taskId: id,
  turnId: id,
  origin: z.url(),
  kind: z.enum(["site", "effect", "record"]),
  purpose: id.max(300),
  fields: z.array(z.string().max(320)).max(32),
});
export type BrowserPrompt = z.infer<typeof BrowserPrompt>;
export const BrowserNotice = z.object({ type: z.literal("browser"), taskId: id });
export const BrowserProfile = z.strictObject({
  id: z.uuid(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
});
export type BrowserProfile = z.infer<typeof BrowserProfile>;
const identity = z.union([z.enum(["task", "private"]), z.uuid()]);
const appearance = z.enum(["system", "light", "dark"]);
const dimension = z.int().min(240).max(2560);
const size = z.enum(["pc", "phone", "tablet", "custom"]);
export const BrowserDisplay = z.strictObject({
  size: size.default("pc"),
  width: dimension.default(390),
  height: dimension.default(844),
  zoom: z.number().min(0.25).max(5).default(1),
  appearance: appearance.default("system"),
});
export type BrowserDisplay = z.infer<typeof BrowserDisplay>;
export const BrowserSettings = z.strictObject({
  display: BrowserDisplay.prefault({}),
  links: z.enum(["system", "app"]).default("system"),
  engine: z.enum(["bing", "baidu", "google", "custom"]).default("bing"),
  custom: z.string().max(2048).default(""),
  float: z.boolean().default(false),
  fps: z.union([z.literal(10), z.literal(15), z.literal(30)]).default(15),
  keys: z.boolean().default(false),
  clicks: z.boolean().default(true),
});
export type BrowserSettings = z.infer<typeof BrowserSettings>;
const box = z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
export const BrowserElement = z.strictObject({
  ref: id.max(80),
  role: z.string().max(48),
  name: z.string().max(120),
  text: z.string().max(200),
  box,
});
export type BrowserElement = z.infer<typeof BrowserElement>;
const styles = z.strictObject({
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  padding: z.int().min(0).max(100).optional(),
  fontSize: z.int().min(8).max(100).optional(),
});
export type BrowserStyle = z.infer<typeof styles>;
export const PreviewState = z.object({
  previewId: id,
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  error: z.string().optional(),
  taskId: id.optional(),
  identity: identity.optional(),
  display: BrowserDisplay.optional(),
  phase: z.enum(["live", "sleep", "restore", "closed"]).optional(),
  controller: z.enum(["user", "ai", "login", "verify"]).optional(),
  detached: z.boolean().optional(),
  revision: time.optional(),
  find: z.object({ current: time, total: time }).optional(),
  shortcut: z.enum(["find", "address", "record", "stopRecord", "show"]).optional(),
  recording: z.boolean().optional(),
  recordKeys: z.boolean().optional(),
  testing: z.boolean().optional(),
  blockedPopup: z.string().max(300).optional(),
  notice: z.string().max(180).optional(),
  paused: z.boolean().optional(),
  point: z.object({ x: z.number(), y: z.number(), at: time }).optional(),
  draft: z.string().max(500).optional(),
  download: z.object({ name: z.string(), received: time, total: time, status: id }).optional(),
});
export type PreviewState = z.infer<typeof PreviewState>;

const preview = { previewId: id };
const page = z.strictObject(preview);
const shot = z.strictObject({ data: z.base64() });
const profiles = z.strictObject({ items: z.array(BrowserProfile), current: identity });
const clip = z.strictObject({ ...preview, clipId: z.uuid() });

// This service runs inside the existing shell boundary, never the engine's public RPC.
export const BrowserApi = {
  methods: {
    previewPending: {
      input: z.strictObject({ taskId: id }),
      output: z.object({ prompt: BrowserPrompt.optional(), page: PreviewState.optional() }),
    },
    previewAnswer: {
      input: z.strictObject({
        id: z.uuid(),
        taskId: id,
        turnId: id,
        decision: z.enum(["once", "task", "deny"]),
      }),
      output: done,
    },
    previewList: {
      input: z.strictObject({ taskId: id }),
      output: z.object({ tabs: z.array(PreviewState), active: id.optional() }),
    },
    previewOpen: {
      input: z.strictObject({
        ...preview,
        url: z.url().max(8192),
        taskId: id.optional(),
        identity: identity.optional(),
        display: BrowserDisplay.optional(),
      }),
      output: PreviewState,
    },
    previewBounds: {
      input: z.strictObject({
        ...preview,
        bounds: box.extend({ width: time, height: time }),
        visible: z.boolean(),
        zoom: z.number(),
      }),
      output: done,
    },
    previewDisplay: {
      input: z.strictObject({ ...preview, display: BrowserDisplay }),
      output: done,
    },
    previewAct: {
      input: z.strictObject({
        ...preview,
        action: z.enum([
          "back",
          "forward",
          "reload",
          "force",
          "stop",
          "restore",
          "sleep",
          "devtools",
          "detach",
          "login",
          "endLogin",
          "cancelDownload",
          "take",
          "continue",
          "openPopup",
          "dismissPopup",
        ]),
      }),
      output: done,
    },
    previewFind: {
      input: z.strictObject({
        ...preview,
        text: z.string().max(512),
        next: z.boolean(),
        forward: z.boolean(),
      }),
      output: done,
    },
    previewShot: { input: page, output: shot },
    previewClose: { input: page, output: done },
    previewProfiles: { input: none, output: profiles },
    previewProfile: {
      input: z.discriminatedUnion("action", [
        z.strictObject({ action: z.literal("create"), name: BrowserProfile.shape.name }),
        z.strictObject({
          action: z.enum(["default", "remove", "clear", "cache"]),
          identity,
          previewId: id.optional(),
        }),
      ]),
      output: profiles,
    },
    previewFreeze: {
      input: page,
      output: shot.extend({
        width: time,
        height: time,
        elements: z.array(BrowserElement).max(500),
      }),
    },
    previewStyle: {
      input: z.strictObject({ ...preview, change: z.strictObject({ ref: id, styles }).nullable() }),
      output: done,
    },
    previewRecordStart: {
      input: page.extend({ keys: z.boolean().optional() }),
      output: z.strictObject({ clipId: z.uuid() }),
    },
    previewFrame: {
      input: clip,
      output: shot.extend({
        key: z.string().optional(),
        click: z.strictObject({ x: z.number(), y: z.number() }).optional(),
      }),
    },
    previewRecordWrite: {
      input: clip.extend({
        data: z
          .base64()
          .min(1)
          .max(4 * 1024 * 1024),
      }),
      output: done,
    },
    previewRecordReview: { input: clip, output: shot },
    previewRecordFinish: {
      input: clip.extend({ attach: z.boolean() }),
      output: z.strictObject({ path: id.optional(), bytes: time.optional() }),
    },
    previewGrant: {
      input: z.strictObject({
        ...preview,
        taskId: id,
        turnId: id,
        origin: z.url(),
        pixels: z.boolean(),
        record: z.boolean(),
      }),
      output: done,
    },
  },
  events: z.object({ type: z.literal("preview"), state: PreviewState }),
} satisfies ServiceDef;

// These are the ONLY model inputs. Scope is supplied by the engine, never the model.
export const BrowserAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.enum(["status", "list", "shot", "close", "stopRecord"]),
  }),
  z.strictObject({
    action: z.literal("record"),
    keys: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.enum(["snapshot", "console", "requests"]),
    offset: z.int().min(0).max(20000).optional(),
  }),
  z.strictObject({ action: z.literal("dialog"), accept: z.boolean() }),
  z.strictObject({
    action: z.literal("key"),
    ref: id.max(80),
    key: z.enum([
      "Enter",
      "Tab",
      "Escape",
      "Space",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Backspace",
    ]),
  }),
  z.strictObject({ action: z.literal("check"), ref: id.max(80), checked: z.boolean() }),
  z.strictObject({ action: z.literal("select"), ref: id.max(80), value: z.string().max(500) }),
  z.strictObject({ action: z.enum(["open", "navigate"]), url: z.url().max(2048) }),
  z.strictObject({ action: z.literal("display"), display: BrowserDisplay }),
  z.strictObject({ action: z.enum(["read", "click", "hover", "submit"]), ref: id.max(80) }),
  z.strictObject({
    action: z.literal("fill"),
    ref: id.max(80),
    text: z
      .string()
      .max(500)
      .regex(/^[^\p{Cc}\p{Cf}]*$/u),
  }),
  z.strictObject({ action: z.literal("scroll"), dy: z.int().min(-2000).max(2000) }),
  z.strictObject({ action: z.literal("wait"), text: id.max(100), ms: z.int().min(100).max(5000) }),
]);
export type BrowserAction = z.infer<typeof BrowserAction>;
export const BrowserRequest = z.strictObject({ taskId: id, turnId: id, operation: BrowserAction });
export type BrowserRequest = z.infer<typeof BrowserRequest>;
export const BrowserReply = z.strictObject({
  error: z.enum(["denied", "login", "changed", "timeout", "taken", "limit", "failed"]).optional(),
  untrusted: z.string().max(21000),
  jpeg: z.base64().max(24000).optional(),
});
export type BrowserReply = z.infer<typeof BrowserReply>;
