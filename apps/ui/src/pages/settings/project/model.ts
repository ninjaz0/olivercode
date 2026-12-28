import {
  type AppSettings,
  type ProjectCopies,
  type ProjectSettings,
  projectKey,
  type SettingKey,
  type TaskSettings,
} from "@olivercode/contracts";
import { pathKey } from "../operations.ts";

export interface Scope {
  dir?: string;
  taskId?: string;
}
export type Change = ProjectSettings & ProjectCopies;

function replaced<T extends object>(
  all: Record<string, T> | undefined,
  key: string,
  value: T | undefined,
) {
  const result = { ...all };
  if (value && Object.keys(value).length)
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  else delete result[key];
  return result;
}
function merge<T extends object>(prev: T | undefined, fields: Partial<T>) {
  const out = { ...prev, ...fields };
  for (const key of Object.keys(out) as (keyof T)[]) if (out[key] === undefined) delete out[key];
  return out;
}

// Undefined fields inherit. A missing change resets this layer, including its
// copy preferences. A model belongs to exactly one AI, so restore them together.
export function settingsPatch(
  s: AppSettings,
  { dir, taskId }: Scope,
  change?: Change,
): Partial<AppSettings> {
  if (!dir) {
    if (!change) return {};
    const { agentId, modelId, permission, place, cleanup, ...rest } = change;
    const patch: Partial<AppSettings> = { ...rest };
    if ("agentId" in change || "modelId" in change || permission) {
      patch.newTask = { ...s.newTask };
      if (permission) patch.newTask.permission = permission;
      if ("agentId" in change || "modelId" in change) {
        patch.newTask.agentId = agentId;
        patch.newTask.modelId = modelId ?? undefined;
        patch.newTask.options = {};
      }
    }
    if (place || cleanup) patch.copies = { ...s.copies, ...cleanup, ...(place && { place }) };
    return patch;
  }
  if (taskId) {
    const prev = s.taskSettings?.[taskId];
    const { projectDir: _, ...own } =
      prev && pathKey(prev.projectDir) === pathKey(dir) ? prev : { projectDir: dir };
    const fields = change && merge<Change>(own, change);
    const next: TaskSettings | undefined =
      fields && Object.keys(fields).length ? { ...fields, projectDir: dir } : undefined;
    return { taskSettings: replaced(s.taskSettings, taskId, next) };
  }
  const key = projectKey(s.projectSettings, dir);
  const copyKey = projectKey(s.copies.projects, dir);
  const { place, cleanup, ...project } = change ?? {};
  const copies: ProjectCopies = {};
  if (change && "place" in change) copies.place = place;
  if (change && "cleanup" in change) copies.cleanup = cleanup;
  const patch: Partial<AppSettings> = {};
  if (!change || Object.keys(project).length)
    patch.projectSettings = replaced(
      s.projectSettings,
      key,
      change && merge(s.projectSettings?.[key], project),
    );
  if (!change || Object.keys(copies).length)
    patch.copies = {
      ...s.copies,
      projects: replaced(
        s.copies.projects,
        copyKey,
        change && merge(s.copies.projects?.[copyKey], copies),
      ),
    };
  return patch;
}
export function inherit(key: SettingKey): Change {
  return key === "agentId" || key === "modelId"
    ? { agentId: undefined, modelId: undefined }
    : { [key]: undefined };
}
