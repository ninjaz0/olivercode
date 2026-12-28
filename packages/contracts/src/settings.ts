// App settings, one JSON file. Every field has a default, so an old or partial file still opens.
import { z } from "zod";
import { id, none, type ServiceDef } from "./service.ts";
import { SpeechLanguage } from "./speech.ts";

// ask: every edit and command. edit: edits inside the folder run, everything else asks.
// auto: the adapter's own review decides what to ask. all: never ask.
export const PermissionMode = z.enum(["ask", "edit", "auto", "all"]);
export type PermissionMode = z.infer<typeof PermissionMode>;
export const SnoozePresets = z
  .array(
    z.strictObject({
      presetId: id,
      label: z.string().trim().min(1).max(80),
      days: z.int().min(0).max(30),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
  )
  .max(20)
  .refine((items) => new Set(items.map((p) => p.presetId)).size === items.length);
export type SnoozePresets = z.infer<typeof SnoozePresets>;
export const TextPurpose = z.enum([
  "title",
  "branch",
  "commit",
  "pull_request",
  "speech",
  "suggestion",
]);
export type TextPurpose = z.infer<typeof TextPurpose>;
export const TextModel = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("off") }),
  z.strictObject({ mode: z.literal("cheap") }),
  z.strictObject({ mode: z.literal("model"), agentId: id, modelId: id }),
]);
export type TextModel = z.infer<typeof TextModel>;
export const AppSettings = z.object({
  // Enabling a purpose can send a short excerpt to a model and consume quota.
  textModels: z.partialRecord(TextPurpose, TextModel).default({}),
  snoozePresets: SnoozePresets.default([]),
  language: z.enum(["zh-CN"]).default("zh-CN"),
  launchAtLogin: z.boolean().default(false),
  keepInTray: z.boolean().default(true),
  openAtLastPrompt: z.boolean().default(true),
  folderOrder: z.enum(["recent", "manual"]).default("recent"),
  confirmDelete: z.boolean().default(true),
  confirmCloseTerminal: z.boolean().default(true),
  quitShortcut: z.enum(["hold", "twice", "once"]).default("hold"),
  theme: z.enum(["light", "dark", "system"]).default("system"),
  textSize: z.enum(["small", "normal", "large"]).default("normal"),
  codeFont: z.string().default(""),
  wrapCode: z.boolean().default(false),
  motion: z.enum(["off", "fast", "normal"]).default("fast"),
  clock: z.enum(["24", "12", "local"]).default("24"),
  quotaDisplay: z.enum(["left", "used"]).default("left"),
  notify: z
    .object({
      modes: z
        .partialRecord(
          z.enum(["waiting", "finished", "failed", "quota"]),
          z.enum(["off", "show", "sound", "both"]),
        )
        .optional(),
      waiting: z.boolean().default(true),
      finished: z.boolean().default(true),
      failed: z.boolean().default(true),
      quota: z.boolean().default(true),
      system: z.boolean().default(true),
      inApp: z.boolean().default(true),
      sound: z.boolean().default(false),
    })
    .prefault({}),
  followUp: z.enum(["next_step", "next_turn", "now"]).default("next_step"),
  sendKey: z.enum(["enter", "mod_enter"]).default("enter"),
  shrinkImages: z.boolean().default(true),
  toolCalls: z.enum(["all", "failed", "folded", "result"]).default("all"),
  openFilesIn: z.enum(["dialog", "panel"]).default("dialog"),
  newTask: z
    .object({
      agentId: id.optional(),
      modelId: id.optional(),
      options: z.record(id, z.union([id, z.boolean()])).default({}),
      permission: PermissionMode.default("ask"),
      projectDir: id.optional(),
    })
    .prefault({}),
  autoResumeQuota: z.boolean().default(false),
  copies: z
    .object({
      // Where new tasks work unless the user picks otherwise.
      place: z.enum(["folder", "copy"]).default("folder"),
      // Absent means OliverCode's own folder.
      dir: id.optional(),
      removeAfterDays: z.union([z.literal(0), z.literal(7), z.literal(30)]).default(0),
      removeWithTask: z.boolean().default(true),
    })
    .prefault({}),
  voice: z
    .object({
      input: z.boolean().default(true),
      language: SpeechLanguage.default("auto"),
      // Absent means the system's default microphone.
      microphone: id.optional(),
      words: z.array(z.string().min(1).max(40)).max(200).default([]),
      folderWords: z.record(id, z.array(z.string().min(1).max(40)).max(200)).default({}),
      dropFillers: z.boolean().default(true),
      press: z.enum(["auto", "hold", "toggle"]).default("auto"),
      reader: z.string().optional(),
      rate: z.number().min(0.5).max(2).default(1),
    })
    .prefault({}),
  diff: z
    .object({
      layout: z.enum(["unified", "split"]).default("unified"),
      colors: z.enum(["standard", "colorblind"]).default("standard"),
      ignoreWhitespace: z.boolean().default(false),
      collapsed: z.boolean().default(false),
    })
    .prefault({}),
  // Choosing a delay still requires a preview and confirmation in each engine.
  autoSettleDays: z.int().min(0).max(3650).default(0),
  keepStepsDays: z.union([z.literal(0), z.literal(30), z.literal(90)]).default(0),
  keepBackupsDays: z.union([z.literal(7), z.literal(30), z.literal(0)]).default(30),
  maxFileMegabytes: z.union([z.literal(16), z.literal(100), z.literal(500)]).default(100),
  keepAwake: z.boolean().default(true),
  resumeAfterRestart: z.boolean().default(false),
  // Only affects a previously queued message when reopening a full conversation.
  // If compaction cannot be confirmed, keep it paused for the user.
  compactQueueOnRestart: z.boolean().default(false),
  sidebar: z
    .object({
      group: z.enum(["progress", "folder", "group"]).default("progress"),
      open: z.boolean().default(true),
      hiddenFolders: z.array(id).default([]),
      rightWidth: z.int().min(280).max(2000).optional(),
      rightOpen: z.boolean().default(true),
    })
    .prefault({}),
  board: z
    .object({
      columns: z.union([z.literal(2), z.literal(3)]).default(2),
      taskIds: z.array(id).default([]),
      // False until the user first moves something, so an empty board stays empty after that.
      arranged: z.boolean().default(false),
    })
    .prefault({}),
  welcomed: z.boolean().default(false),
});
export type AppSettings = z.infer<typeof AppSettings>;
export const SettingsApi = {
  methods: {
    get: { input: none, output: AppSettings },
    // Top-level fields given here replace the stored ones. Validated as a whole before saving.
    set: { input: z.record(z.string(), z.json()), output: AppSettings },
  },
  events: z.object({ type: z.literal("changed"), settings: AppSettings }),
} satisfies ServiceDef;

export type NoticeKind = "waiting" | "finished" | "failed" | "quota";
export type NoticeMode = "show" | "off" | "both" | "sound";
export function noticeMode(prefs: AppSettings["notify"], kind: NoticeKind): NoticeMode {
  return prefs.modes?.[kind] ?? (!prefs[kind] ? "off" : prefs.sound ? "both" : "show");
}
