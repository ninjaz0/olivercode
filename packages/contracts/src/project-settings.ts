// Only the user's private settings participate in inheritance. Repository advice is
// deliberately not a layer, even for a trusted project.
import { z } from "zod";
import { BrowserAccess } from "./browser.ts";
import { credential } from "./forge.ts";
import { id } from "./service.ts";
import type { AppSettings } from "./settings.ts";
import { TextServiceModel } from "./text-services.ts";

export const PermissionMode = z.enum(["ask", "edit", "auto", "all"]);
export type PermissionMode = z.infer<typeof PermissionMode>;
export const CopyDays = z.union([z.literal(0), z.literal(7), z.literal(30)]);
export const CopyPlace = z.enum(["folder", "copy"]);
export const CopyCleanup = z.object({
  removeAfterDays: CopyDays.default(0),
  removeSettledAfterDays: CopyDays.optional(),
  removeWithTask: z.boolean().default(true),
  keepUnchanged: z.boolean().optional(),
  keepReturned: z.boolean().optional(),
});
export type CopyCleanup = z.infer<typeof CopyCleanup>;
export const ProjectCopies = z.object({
  place: CopyPlace.optional(),
  cleanup: CopyCleanup.optional(),
});
export type ProjectCopies = z.infer<typeof ProjectCopies>;
export const ResponseMode = z.enum(["stream", "turn"]);
export const NoticePolicy = z.enum(["normal", "needed", "off"]);
export const PrepareCommand = z
  .string()
  .max(8192)
  .refine((s) => !s.includes("\0"));
export const TextModel = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("off") }),
  z.strictObject({ mode: z.literal("cheap") }),
  TextServiceModel,
  z.strictObject({ mode: z.literal("model"), agentId: id, modelId: id }),
]);
export type TextModel = z.infer<typeof TextModel>;
export const GitPreferences = z.strictObject({
  mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
  removeCredits: z.boolean().optional(),
  useTemplate: z.boolean().optional(),
  style: z.enum(["simple", "conventional", "project"]).optional(),
  writing: z.string().max(2000).optional(),
  writer: TextModel.optional(),
  remoteStart: z.boolean().optional(),
  naming: z.enum(["random", "task", "model"]).optional(),
  prefix: z.string().max(64).optional(),
  branchAdvice: z.string().max(800).optional(),
  organized: z.boolean().optional(),
  interval: z.int().min(1).max(1440).optional(),
  backgroundInterval: z.int().min(1).max(1440).optional(),
  autoKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type GitPreferences = z.infer<typeof GitPreferences>;
export function gitPreferences(s: AppSettings, dir = ""): GitPreferences {
  const project = lookup(s.projectSettings, dir)?.git;
  return { ...s.git, ...project, autoKey: project?.autoKey };
}
export const ProjectSettings = z.strictObject({
  git: GitPreferences.optional(),
  browserAccess: BrowserAccess.optional(),
  agentId: id.optional(),
  modelId: id.nullable().optional(),
  permission: PermissionMode.optional(),
  responseMode: ResponseMode.optional(),
  resumeAfterRestart: z.boolean().optional(),
  prepareCommand: PrepareCommand.optional(),
  noticePolicy: NoticePolicy.optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;
export const TaskSettings = ProjectSettings.extend({
  reviewUrl: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .refine((s) => {
      const u = URL.parse(s);
      if (!u || u.username || u.password || credential.test(s)) return false;
      return ![...u.searchParams].some(
        ([k, v]) =>
          v &&
          (/^(?:access_token|token|auth|password|api[_-]?key|signature|x-amz-signature)$/i.test(
            k,
          ) ||
            credential.test(v)),
      );
    })
    .optional(),
  ...ProjectCopies.shape,
  // Moving a task must not carry a command or permission into the new folder.
  projectDir: id,
});
export type TaskSettings = z.infer<typeof TaskSettings>;

function pathKey(root: string) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(root)
    ? root.replaceAll("/", "\\").toLowerCase().replace(/\\+$/, "")
    : root;
}

export function projectKey(map: Record<string, unknown> | undefined, root: string) {
  if (!map || Object.hasOwn(map, root) || !/^(?:[a-z]:[\\/]|\\\\)/i.test(root)) return root;
  const key = pathKey(root);
  return Object.keys(map).find((path) => pathKey(path) === key) ?? root;
}

function lookup<T>(map: Record<string, T> | undefined, root: string) {
  const key = projectKey(map, root);
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function projectCopies(copies: AppSettings["copies"], root: string) {
  return lookup(copies.projects, root);
}
export function copyPreferences(copies: AppSettings["copies"], root: string) {
  const own = projectCopies(copies, root);
  return { place: own?.place ?? copies.place, cleanup: own?.cleanup ?? CopyCleanup.parse(copies) };
}

export type SettingSource = "global" | "project" | "task";
export type SettingKey = keyof (ProjectSettings & ProjectCopies);

// The directory is the original project, never the path of a working copy.
// A null model requests the selected AI's default. An empty command disables it.
// A resolved command is a preview only, not consent to run it.
export function effectiveSettings(settings: AppSettings, projectDir = "", taskId?: string) {
  const project = {
    ...lookup(settings.projectSettings, projectDir),
    ...projectCopies(settings.copies, projectDir),
  };
  const candidate =
    taskId && settings.taskSettings && Object.hasOwn(settings.taskSettings, taskId)
      ? settings.taskSettings[taskId]
      : undefined;
  const task =
    candidate && pathKey(candidate.projectDir) === pathKey(projectDir) ? candidate : undefined;
  const sources = {} as Record<SettingKey, SettingSource>;
  const choose = <K extends SettingKey>(key: K, fallback: TaskSettings[K]) => {
    if (task?.[key] !== undefined) {
      sources[key] = "task";
      return task[key];
    }
    if (project[key] !== undefined) {
      sources[key] = "project";
      return project[key];
    }
    sources[key] = "global";
    return fallback;
  };
  choose("git", settings.git);
  const agentId = choose("agentId", settings.newTask.agentId);
  let modelId = choose("modelId", settings.newTask.modelId);
  const owner =
    sources.modelId === "task"
      ? agentId
      : sources.modelId === "project"
        ? (project.agentId ?? settings.newTask.agentId)
        : settings.newTask.agentId;
  if (owner !== agentId) {
    modelId = undefined;
    sources.modelId = sources.agentId;
  }
  return {
    agentId,
    browserAccess: choose("browserAccess", settings.browserAccess) ?? "ask",
    modelId: modelId ?? undefined,
    permission: choose("permission", settings.newTask.permission) ?? "ask",
    place: choose("place", settings.copies.place) ?? "folder",
    cleanup: choose("cleanup", CopyCleanup.parse(settings.copies)) ?? CopyCleanup.parse({}),
    responseMode: choose("responseMode", settings.responseMode) ?? "stream",
    resumeAfterRestart: choose("resumeAfterRestart", settings.resumeAfterRestart) ?? false,
    prepareCommand: choose("prepareCommand", settings.prepareCommand) ?? "",
    noticePolicy: choose("noticePolicy", settings.noticePolicy) ?? "normal",
    sources,
  };
}
export type EffectiveSettings = ReturnType<typeof effectiveSettings>;
