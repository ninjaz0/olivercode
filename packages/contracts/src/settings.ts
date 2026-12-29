// App settings, one JSON file. Every field has a default, so an old or partial file still opens.
import { z } from "zod";
import { Appearance, KeyMap, Sounds } from "./appearance.ts";
import { BrowserAccess, BrowserSettings } from "./browser.ts";
import { CaptureSettings } from "./capture.ts";
import { DeviceSettings } from "./devices.ts";
import { HealthSettings } from "./health.ts";
import {
  CopyCleanup,
  CopyDays,
  CopyPlace,
  GitPreferences,
  NoticePolicy,
  PermissionMode,
  PrepareCommand,
  ProjectCopies,
  ProjectSettings,
  ResponseMode,
  TaskSettings,
  TextModel,
} from "./project-settings.ts";
import { id, none, type ServiceDef } from "./service.ts";
import { DictationModel, SpeechLanguage, SpeechProvider } from "./speech.ts";
import { TerminalAction } from "./terminal.ts";
import { TitleInstructions } from "./text-services.ts";
import { UsageSettings } from "./usage.ts";

// ask: every edit and command. edit: edits inside the folder run, everything else asks.
// auto: the adapter's own review decides what to ask. all: never ask.
export { PermissionMode };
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
export const maxTextCalls = 1000;
const daily = z.int().min(0).max(maxTextCalls);
const TextLimits = z.object({
  title: daily.default(100),
  branch: daily.default(50),
  commit: daily.default(50),
  pull_request: daily.default(50),
  speech: daily.default(200),
  suggestion: daily.default(100),
});
// Local midnight to local midnight, including 23- and 25-hour days.
export function textDay(at: number) {
  const date = new Date(at);
  const from = date.setHours(0, 0, 0, 0);
  const to = date.setDate(date.getDate() + 1);
  return { from, to };
}
export { TextModel } from "./project-settings.ts";

// Per-device display preferences. Membership, reminders and manual task/group
// positions stay in the engine. A saved view contains a query, never task rows.
const grouping = z.enum(["folder", "repository"]);
const sort = z.enum(["default", "created", "recent"]);
const view = z.object({
  group: z.enum(["progress", "folder", "group"]),
  sort,
  grouping,
  hiddenFolders: z.array(id),
  folderOrder: z.enum(["recent", "manual"]),
  search: z.string().max(200),
  unread: z.boolean(),
});
const label = id.trim().min(1).max(64);
const badge = z.object({
  icon: z.enum(["folder", "list", "branch", "spark", "goal", "cube", "people", "gift"]).optional(),
  text: id.max(8).optional(),
  image: z
    .string()
    .max(16384)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/)
    .optional(),
  tint: z.enum(["blue", "amber", "green", "none"]).optional(),
  grouping: grouping.optional(),
});
const unique = <T>(items: T[]) => new Set(items).size === items.length;
const rowFields = z
  .array(z.enum(["title", "status", "agent", "project", "time", "pull"]))
  .refine(unique)
  .optional();
export const Organizer = z.object({
  badges: z.record(id, badge).default({}),
  order: z.array(id).refine(unique).default([]),
  grouping: grouping.default("folder"),
  sort: sort.default("default"),
  collapsed: z.array(id).default([]),
  outside: z.array(id).default([]),
  views: z
    .array(view.extend({ id, name: label }))
    .max(100)
    .default([]),
  row: rowFields,
  suggestedRow: rowFields,
  cards: z
    .array(z.enum(["steps", "changes", "helpers", "terminal"]))
    .min(1)
    .refine(unique)
    .optional(),
  entries: z
    .array(z.enum(["auto", "usage", "pr", "issues", "board", "tools"]))
    .refine(unique)
    .optional(),
  multiline: z.boolean().default(true),
  width: z.int().min(245).max(440).optional(),
  hiddenPanels: z
    .array(
      z.enum(["changes", "files", "web", "terminal", "side", "helpers", "pr", "issues", "devices"]),
    )
    .default([]),
  proactive: z.array(z.enum(["helpers", "pr", "changes"])).default([]),
  inMain: z.array(z.enum(["helpers", "side"])).default([]),
  afterSend: z.enum(["stay", "next", "new"]).default("stay"),
  startIn: z.enum(["recent", "choose", "scratch"]).default("recent"),
  settleMerged: z.boolean().default(false),
  keepLinked: z.boolean().default(false),
});
export type Organizer = z.infer<typeof Organizer>;
export const AppSettings = z.object({
  organizer: Organizer.optional(),
  browser: BrowserSettings.prefault({}),
  devices: DeviceSettings.prefault({}),
  browserAccess: BrowserAccess.default("ask"),
  git: GitPreferences.optional(),
  gitAuthor: z.strictObject({ name: id.max(200), email: id.max(320) }).optional(),
  // Enabling a purpose can send a short excerpt to a model and consume quota.
  textModels: z.partialRecord(TextPurpose, TextModel).default({}),
  textLimits: TextLimits.prefault({}),
  titleInstructions: TitleInstructions.prefault({}),
  capture: CaptureSettings.prefault({}),
  snoozePresets: SnoozePresets.default([]),
  projectSettings: z.record(id, ProjectSettings).optional(),
  taskSettings: z.record(id, TaskSettings).optional(),
  responseMode: ResponseMode.default("stream"),
  prepareCommand: PrepareCommand.default(""),
  noticePolicy: NoticePolicy.default("normal"),
  scratchCleanupDays: CopyDays.default(0),
  showTabs: z.boolean().default(false),
  language: z.enum(["zh-CN"]).default("zh-CN"),
  launchAtLogin: z.boolean().default(false),
  keepInTray: z.boolean().default(true),
  foldBackground: z.boolean().default(true),
  screenReader: z.enum(["off", "status", "messages", "steps"]).default("status"),
  titleStatus: z.boolean().default(true),
  openAtLastPrompt: z.boolean().default(true),
  folderOrder: z.enum(["recent", "manual"]).default("recent"),
  confirmDelete: z.boolean().default(true),
  confirmCloseTerminal: z.boolean().default(true),
  // Both can be undone for a few seconds, so asking first is a choice.
  confirmUnpin: z.boolean().default(false),
  confirmArchive: z.boolean().default(false),
  terminalActions: z.array(TerminalAction).max(50).optional(),
  quitShortcut: z.enum(["hold", "twice", "once"]).default("hold"),
  theme: z.enum(["light", "dark", "system"]).default("system"),
  appearance: Appearance.optional(),
  // A recovery switch independent of both the CSS file and theme selection.
  cssEnabled: z.boolean().optional(),
  shortcuts: z.object({ win: KeyMap.optional(), mac: KeyMap.optional() }).optional(),
  sounds: Sounds.optional(),
  textSize: z.enum(["small", "normal", "large"]).default("normal"),
  codeFont: z.string().default(""),
  wrapCode: z.boolean().default(false),
  mathRendering: z.boolean().default(true),
  motion: z.enum(["off", "fast", "normal"]).default("fast"),
  clock: z.enum(["24", "12", "local"]).default("24"),
  usage: UsageSettings.prefault({}),
  health: HealthSettings.prefault({}),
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
  richComposer: z.boolean().default(false),
  showContextLeft: z.boolean().default(false),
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
  handoffChars: z.int().min(0).max(32000).optional(),
  aiInstallSource: z.enum(["vendors", "registry", "local"]).optional(),
  aiHealth: z
    .strictObject({ foreground: z.int().min(0).max(1440), hidden: z.int().min(0).max(1440) })
    .optional(),
  projectAllowedAgents: z.record(id, z.array(id)).optional(),
  autoResumeQuota: z.boolean().default(false),
  copies: z
    .object({
      // Where new tasks work unless the user picks otherwise.
      place: CopyPlace.default("folder"),
      // Absent means OliverCode's own folder.
      dir: id.optional(),
      ...CopyCleanup.shape,
      prepareWhileTyping: z.boolean().optional(),
      projects: z.record(id, ProjectCopies).optional(),
    })
    .prefault({}),
  voice: z
    .object({
      input: z.boolean().default(true),
      language: SpeechLanguage.default("auto"),
      // Absent means the system's default microphone.
      microphone: id.optional(),
      backupMicrophones: z.array(id.max(512)).max(8).default([]),
      filterPauses: z.boolean().default(true),
      keepAudio: z.union([z.literal(0), z.literal(1), z.literal(7)]).default(0),
      model: DictationModel.default("int8"),
      idleMinutes: z
        .union([z.literal(0), z.literal(1), z.literal(3), z.literal(10), z.literal(30)])
        .default(3),
      preload: z.boolean().default(false),
      destination: SpeechProvider.or(z.literal("local")).default("local"),
      translate: z.boolean().default(false),
      correction: z.string().max(32).default("不对"),
      instructions: z.string().max(600).default(""),
      narration: SpeechProvider.or(z.enum(["system", "melo"])).default("system"),
      readLanguage: z.enum(["zh", "en"]).default("zh"),
      onlineVoice: z.string().max(60).default(""),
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
  keepPreviewDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(0)]).default(30),
  keepStepsDays: z.union([z.literal(0), z.literal(30), z.literal(90)]).default(0),
  keepBackupsDays: z.union([z.literal(7), z.literal(30), z.literal(0)]).default(30),
  maxFileMegabytes: z.union([z.literal(16), z.literal(100), z.literal(500)]).default(100),
  keepAwake: z.boolean().default(true),
  resumeAfterRestart: z.boolean().default(false),
  resumeInterrupted: z.boolean().default(false),
  cachePolicy: z.enum(["remind", "off", "auto5m", "auto1h"]).default("off"),
  compactAfterSchedule: z.boolean().default(false),
  idleCompaction: z.enum(["off", "halfHour", "twoHours"]).default("off"),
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

// Automatic review and automatic approval of edits are distinct policies.
// Neither can be substituted for the other without broadening permissions.
export function limitPermission(request: PermissionMode, ceiling?: PermissionMode): PermissionMode {
  if (!ceiling || ceiling === "all" || request === ceiling || request === "ask") return request;
  if (request === "all") return ceiling;
  return "ask";
}
