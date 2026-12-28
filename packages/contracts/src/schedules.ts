// Things to do at set times. They run while OliverCode is open, tray included.
import { z } from "zod";
import { id, none, type ServiceDef, text, time } from "./service.ts";
import { PermissionMode } from "./settings.ts";
import { BlankValues } from "./tools.ts";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
// All times are this computer's local time, so 08:30 stays 08:30 when the clocks change.
export const Cadence = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("daily"), time: clock }),
  // 1 is Monday, 7 is Sunday.
  z.strictObject({
    kind: z.literal("weekly"),
    days: z.array(z.int().min(1).max(7)).min(1).max(7),
    time: clock,
  }),
  // A month without this day uses its last day.
  z.strictObject({ kind: z.literal("monthly"), day: z.int().min(1).max(31), time: clock }),
  z.strictObject({ kind: z.literal("every"), minutes: z.int().min(5).max(10080) }),
  z.strictObject({ kind: z.literal("once"), at: time.max(8640000000000000) }),
]);
export type Cadence = z.infer<typeof Cadence>;
// Plain words, or a tool from the toolbox with its blanks filled in.
export const ScheduleWork = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: text.max(20000) }),
  z.strictObject({ kind: z.literal("tool"), toolId: id, values: BlankValues }),
]);
export type ScheduleWork = z.infer<typeof ScheduleWork>;
export const ScheduleRun = z.object({
  runId: id,
  scheduleId: id,
  // When it was due. `manual` runs were started with "现在做一次".
  dueAt: time,
  manual: z.boolean().default(false),
  startedAt: time.optional(),
  endedAt: time.optional(),
  // waiting: the task needs the user. skipped: the previous run was still going.
  // missed: OliverCode was closed or the computer was asleep, and it was not made up.
  state: z.enum(["running", "waiting", "done", "failed", "skipped", "missed"]),
  // The task may have been deleted since.
  taskId: id.optional(),
  // First message of this run. A reused task may contain many turns.
  entryId: id.optional(),
  note: z
    .string()
    .max(240)
    .refine((s) => Array.from(s).length <= 120)
    .optional(),
  reason: z.string().optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;
// Retained on queued messages so delivery can recheck the exact target.
export const ScheduledDelivery = z.strictObject({
  scheduleId: id,
  runId: id,
  projectDir: id,
  agentId: id,
  modelId: id.optional(),
  permission: PermissionMode,
  fresh: z.boolean(),
  quiet: z.boolean(),
});
export type ScheduledDelivery = z.infer<typeof ScheduledDelivery>;
export const ConditionCommand = text.max(2048).refine((s) => !/[\p{Cc}\p{Bidi_Control}]/u.test(s));
const draft = {
  title: text.max(80).optional(),
  work: ScheduleWork,
  projectDir: id,
  agentId: id,
  modelId: id.optional(),
  settings: z.record(id, z.union([id, z.boolean()])).default({}),
  permission: PermissionMode.default("ask"),
  cadence: Cadence,
  // fresh: keep the task and its history, start a new AI session each time.
  mode: z.enum(["new", "same", "fresh"]).default("new"),
  targetTaskId: id.optional(),
  busyPolicy: z.enum(["skip", "next_turn", "next_step"]).default("skip"),
  condition: ConditionCommand.optional(),
  // "没什么事就不提醒"
  quiet: z.boolean().default(false),
  // Make up a missed time once when OliverCode opens again.
  catchUp: z.boolean().default(true),
};
export const ScheduleDraft = z.strictObject(draft);
export type ScheduleDraft = z.infer<typeof ScheduleDraft>;
export const Schedule = z.object({
  ...draft,
  scheduleId: id,
  title: text,
  enabled: z.boolean(),
  createdAt: time,
  updatedAt: time,
  nextAt: time.optional(),
  lastRun: ScheduleRun.optional(),
  // The task "same" keeps adding to.
  taskId: id.optional(),
  // It cannot run until the user fixes this. Shown on the row.
  // Stable for the duration of one problem, including across restarts.
  problemId: id.optional(),
  problem: z
    .enum(["untrusted", "folder_missing", "agent_missing", "tool_missing", "target_archived"])
    .optional(),
});
export type Schedule = z.infer<typeof Schedule>;
const one = z.strictObject({ scheduleId: id });
export const SchedulesApi = {
  methods: {
    list: {
      input: none,
      output: z.object({ schedules: z.array(Schedule), damaged: z.number().optional() }),
    },
    // Saving counts as "from now on": times already past are never made up.
    save: {
      input: z.strictObject({ scheduleId: id.optional(), schedule: ScheduleDraft }),
      output: Schedule,
    },
    setEnabled: {
      input: z.strictObject({ scheduleId: id, enabled: z.boolean() }),
      output: Schedule,
    },
    remove: { input: one, output: z.object({ undoId: id }) },
    restore: { input: z.strictObject({ undoId: id }), output: Schedule },
    runNow: { input: one, output: ScheduleRun },
    runs: {
      input: z.strictObject({ scheduleId: id, limit: z.int().min(1).max(200).optional() }),
      output: z.object({ runs: z.array(ScheduleRun) }),
    },
    // The next few times, shown while editing.
    preview: {
      input: z.strictObject({ cadence: Cadence }),
      output: z.object({ times: z.array(time) }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("schedule"), schedule: Schedule }),
    z.object({ type: z.literal("removed"), scheduleId: id }),
    z.object({ type: z.literal("run"), run: ScheduleRun }),
  ]),
} satisfies ServiceDef;

// Shared by the desktop timer, the editor and the browser demo. Move between calendar
// dates, not by 24 hours. Date chooses the earlier instant in a fold and advances a
// nonexistent time by the length of the gap.
export function calendarTime(cadence: Extract<Cadence, { time: string }>, day: number) {
  const date = new Date(day);
  return +new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    Number(cadence.time.slice(0, 2)),
    Number(cadence.time.slice(3)),
  );
}

export function calendarDay(at: number) {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

// Strictly after (or before) the boundary. For intervals the boundary is the anchor.
export function scheduleTime(cadence: Cadence, boundary: number, direction: 1 | -1 = 1) {
  if (cadence.kind === "once")
    return direction * (cadence.at - boundary) > 0 ? cadence.at : undefined;
  if (cadence.kind === "every") return boundary + direction * cadence.minutes * 60000;
  const day = new Date(calendarDay(boundary));
  for (let i = 0; i <= 7; i++) {
    if (cadence.kind === "monthly") {
      const end = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0));
      day.setUTCDate(Math.min(cadence.day, end.getUTCDate()));
    }
    if (cadence.kind !== "weekly" || cadence.days.includes(day.getUTCDay() || 7)) {
      const at = calendarTime(cadence, +day);
      if (direction * (at - boundary) > 0) return at;
    }
    if (cadence.kind === "monthly") day.setUTCMonth(day.getUTCMonth() + direction, 1);
    else day.setUTCDate(day.getUTCDate() + direction);
  }
  return undefined;
}

export function upcomingTimes(cadence: Cadence, now: number) {
  const times: number[] = [];
  while (times.length < 3) {
    const next = scheduleTime(cadence, times.at(-1) ?? now);
    if (next === undefined) break;
    times.push(next);
  }
  return times;
}
