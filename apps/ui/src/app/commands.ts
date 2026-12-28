import type { Command, EnginePort, Task, TaskBox } from "@olivercode/contracts";
import { text } from "./text.ts";
import { flow } from "./workflows.ts";

type WithoutId<T> = T extends Command ? Omit<T, "commandId"> : never;
export type Action = WithoutId<Command>;
export async function command(engine: EnginePort, action: Action) {
  const commandId = crypto.randomUUID();
  const r = await engine.request({ ...action, commandId });
  if (r.type !== "receipt" || r.commandId !== commandId) throw new Error("invalid_receipt");
  if (r.status !== "done") throw new Error(r.error ?? r.status);
}
export function failure(error: unknown, fallback: string = text.rejected) {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : error instanceof Error
        ? error.message
        : error;
  if (typeof code !== "string") return fallback;
  if (code.includes("not_implemented") || code.startsWith("mock_missing")) return text.unsupported;
  switch (code) {
    case "accepted":
      return text.accepted;
    case "stale_preview":
      return flow.stalePreview;
    case "unknown_preset":
      return flow.missingPreset;
    case "stale_anchor":
      return flow.stale;
    case "unknown_group":
      return flow.missingGroup;
    case "unsaved_copy":
      return flow.copy;
    case "schedule_in_use":
      return flow.scheduled;
    case "not_trusted":
    case "untrusted_project":
      return flow.untrusted;
    case "stale_turn":
      return flow.match;
    case "same_project":
      return flow.same;
    case "inactive_task":
      return flow.unavailable;
    case "not_found":
      return text.missing;
    case "task_busy":
      return text.busy;
    case "changed":
      return text.changed;
    default:
      return fallback;
  }
}
type Reversible = Extract<
  Action,
  { type: "set_box" | "pin" | "set_group" | "mark_read" | "rename" }
>;
const restored = new WeakMap<EnginePort, Map<string, { logical: number; actual: number }>>();
// An inverse also advances the engine revision. Only our own immediately preceding
// successful inverse can bridge the two revisions when undoing twice on one task.
export async function inverse(engine: EnginePort, old: Task, ...actions: Reversible[]) {
  const map = restored.get(engine) ?? new Map<string, { logical: number; actual: number }>();
  restored.set(engine, map);
  const previous = map.get(old.taskId);
  const logical = old.sidebarRevision ?? 0;
  let expectedRevision = previous?.logical === logical + 1 ? previous.actual : logical + 1;
  for (const action of actions) {
    await command(engine, { ...action, expectedRevision });
    expectedRevision++;
  }
  map.set(old.taskId, { actual: expectedRevision, logical });
}

export type Placement = { box: TaskBox; wakeAt?: number; wakeOnQuota?: boolean; presetId?: string };
export function placement(task: Task): Placement {
  return {
    box: task.box,
    ...(task.wakeAt != null && { wakeAt: task.wakeAt }),
    ...(task.wakeOnQuota && { wakeOnQuota: true }),
  };
}
export async function restoreBox(
  engine: EnginePort,
  old: Task,
  applied: Placement,
  current?: Task,
) {
  if (
    !current ||
    current.box !== applied.box ||
    (!applied.presetId && current.wakeAt !== applied.wakeAt) ||
    current.wakeOnQuota !== !!applied.wakeOnQuota
  )
    throw new Error("changed");
  const prior: Placement =
    old.wakeAt !== undefined && old.wakeAt <= Date.now() ? { box: "active" } : placement(old);
  const actions: Reversible[] = [{ type: "set_box", taskId: old.taskId, ...prior }];
  if (old.pinned && !current.pinned)
    actions.push({
      type: "pin",
      taskId: old.taskId,
      pinned: true,
      pinnedAt: old.pinnedAt ?? old.updatedAt,
    });
  await inverse(engine, old, ...actions);
}
// Dispatch before showing undo. Closing the window must not cancel a pending timer.
export async function batch(tasks: Task[], apply: (task: Task) => Promise<void>) {
  const results = await Promise.allSettled(tasks.map(apply));
  const done = tasks.filter((_, i) => results[i]?.status === "fulfilled");
  const failed = tasks.filter((_, i) => results[i]?.status === "rejected");
  const reason = results.find((r) => r.status === "rejected")?.reason;
  return {
    done,
    failed,
    error: failed.length
      ? done.length
        ? text.partial(done.length, failed.length)
        : failure(reason)
      : undefined,
  };
}
export type Preset = keyof typeof text.times;
export function snooze(preset: Preset, now = new Date()): Placement {
  const box = "snoozed";
  if (preset === "quota") return { box, wakeOnQuota: true };
  if (preset === "never") return { box };
  if (preset === "hour") return { box, wakeAt: now.getTime() + 3600000 };
  const date = new Date(now);
  date.setHours(preset === "tonight" ? 20 : 9, 0, 0, 0);
  if (preset === "tomorrow") date.setDate(date.getDate() + 1);
  if (preset === "monday")
    date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || (date > now ? 0 : 7)));
  return { box, wakeAt: date.getTime() };
}
