// What only the desktop main process can do: windows, dialogs, system, web preview.
import { z } from "zod";
import { ShortcutFile, SoundEvent, ThemeExport } from "./appearance.ts";
import { Prompt } from "./prompt.ts";
import { Visual } from "./render.ts";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export * from "./prompt.ts";

export const PreviewState = z.object({
  previewId: id,
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  error: z.string().optional(),
});
export type PreviewState = z.infer<typeof PreviewState>;
const bounds = z.strictObject({ x: z.number(), y: z.number(), width: time, height: time });
const preview = { previewId: id };
export const ShellApi = {
  methods: {
    info: {
      input: none,
      output: z.object({
        version: z.string(),
        platform: z.enum(["win32", "darwin", "linux"]),
        // Space the system window buttons take in the title bar.
        titleBar: z.object({ left: z.number(), right: z.number(), height: z.number() }),
        homeDir: id,
        // Installed app only: whether it runs the AIs on this computer or the stand-in.
        // Absent in development and in the browser, where there is nothing to switch.
        realAI: z.boolean().optional(),
        // Only the installed Windows app offers registration.
        promptLinks: z.boolean().optional(),
      }),
    },
    prompt: {
      input: z.strictObject({ ack: id.optional() }),
      output: z.object({ item: z.strictObject({ id, prompt: Prompt }).nullable() }),
    },
    setPromptLinks: { input: z.strictObject({ enabled: z.boolean() }), output: done },
    // Main process asks where to save. A web page cannot name a destination.
    exportPreferences: {
      input: z.union([ThemeExport, ShortcutFile]),
      output: z.object({ saved: z.boolean() }),
    },
    appearanceReady: { input: none, output: done },
    pickFolder: { input: none, output: z.object({ path: id.nullable() }) },
    pasteText: {
      input: z.strictObject({ text: id.max(50 * 1024 * 1024) }),
      output: z.object({ path: id }),
    },
    pickFiles: {
      input: z.strictObject({ multiple: z.boolean(), imagesOnly: z.boolean().optional() }),
      output: z.object({ paths: z.array(id), sizes: z.array(time).optional() }),
    },
    exportPlan: {
      input: z.strictObject({ markdown: id.max(16 * 1024 * 1024) }),
      output: z.object({ path: id.nullable() }),
    },
    pickSave: {
      input: z.strictObject({ name: id, extension: id }),
      output: z.object({ path: id.nullable() }),
    },
    // Only paths inside a trusted folder, http(s) addresses, or OliverCode's own folders.
    openFile: {
      input: z.strictObject({
        projectDir: id,
        path: z.string(),
        with: z.enum(["default", "folder", "editor"]),
      }),
      output: done,
    },
    openUrl: { input: z.strictObject({ url: z.url() }), output: done },
    exportLogs: { input: none, output: z.object({ path: id.nullable() }) },
    setBadge: { input: z.strictObject({ waiting: time }), output: done },
    notify: {
      input: z.strictObject({ taskId: id, title: z.string(), body: z.string() }),
      output: done,
    },
    quit: { input: none, output: done },
    // `ask` may show the system's own question. "denied" can only be changed in system settings.
    microphone: {
      input: z.strictObject({ ask: z.boolean() }),
      output: z.object({ state: z.enum(["granted", "denied", "undecided", "missing"]) }),
    },
    openMicrophoneSettings: { input: none, output: done },
    // The host asks the user itself, then restarts the engine and reloads the page.
    // Rejects with "cancelled" if they say no, and "unsupported" outside the installed app.
    setRealAI: { input: z.strictObject({ enabled: z.boolean() }), output: done },
    // No caller-controlled destination, navigation target or executable markup.
    showVisual: { input: z.strictObject({ visual: Visual, dark: z.boolean() }), output: done },
    saveVisual: {
      input: z.strictObject({ data: z.base64().min(1).max(4194304) }),
      output: z.strictObject({ saved: z.boolean() }),
    },
    previewOpen: { input: z.strictObject({ ...preview, url: z.url() }), output: PreviewState },
    previewBounds: {
      input: z.strictObject({ ...preview, bounds, visible: z.boolean(), zoom: z.number() }),
      output: done,
    },
    previewAct: {
      input: z.strictObject({ ...preview, action: z.enum(["back", "forward", "reload", "stop"]) }),
      output: done,
    },
    previewShot: { input: z.strictObject(preview), output: z.object({ data: z.base64() }) },
    previewClose: { input: z.strictObject(preview), output: done },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("prompt_available") }),
    z.object({ type: z.literal("preview"), state: PreviewState }),
    // From notifications, the tray and the menu bar.
    z.object({
      type: z.literal("go"),
      to: z.enum(["task", "new", "board", "tools", "settings", "auto", "usage"]),
      taskId: id.optional(),
    }),
    z.object({ type: z.literal("spelling_unavailable") }),
    z.object({ type: z.literal("sound"), event: SoundEvent, at: time }),
    z.object({ type: z.literal("notice"), taskId: id, title: z.string(), body: z.string() }),
    z.object({ type: z.literal("quit_requested") }),
    z.object({ type: z.literal("system_theme"), dark: z.boolean() }),
    z.object({ type: z.literal("window"), focused: z.boolean(), visible: z.boolean() }),
  ]),
} satisfies ServiceDef;
