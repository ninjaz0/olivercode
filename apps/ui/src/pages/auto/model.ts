import {
  type BlankValues,
  Cadence,
  calendarDay,
  type Schedule,
  type Tool,
} from "@olivercode/contracts";
import { go, type Route } from "../../app/route.ts";
import { blanksOf, reading } from "../tools/model.ts";
import { kindNames, text, weekdays } from "./text.ts";

export { label } from "./shared/text.ts";
export const pad = (n: number) => String(n).padStart(2, "0");
function stamp(at: number) {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const dayMs = 86400000;
export function dateLabel(
  at: number,
  now: number,
  clock: Intl.DateTimeFormat,
  format: "full" | "short" | "last" = "full",
) {
  const short = format === "short";
  const date = new Date(at);
  const days = (calendarDay(at) - calendarDay(now)) / dayMs;
  const day =
    days === 0
      ? text.today
      : days === 1
        ? text.tomorrow
        : days === -1
          ? text.yesterday
          : !short && Math.abs(days) < 7
            ? text.week(date.getDay() || 7)
            : (short ? text.shortDate : text.monthDate)(date.getMonth() + 1, date.getDate());
  if (format === "last" && days <= -7) return day;
  return `${day} ${clock.format(at)}`;
}
export function when(c: Cadence, now: number, clock: Intl.DateTimeFormat) {
  switch (c.kind) {
    case "daily":
      return `${kindNames.daily} ${c.time}`;
    case "weekly":
      return `${kindNames.weekly}${[...new Set(c.days)]
        .sort()
        .map((n) => weekdays[n - 1])
        .join("、")} ${c.time}`;
    case "monthly":
      return `${text.monthly(c.day)} ${c.time}`;
    case "every":
      return text.every(c.minutes);
    case "once":
      return `${kindNames.once} · ${dateLabel(c.at, now, clock, "short")}`;
  }
}
export function timeFields(c: Cadence = { kind: "daily", time: "09:00" }, now = Date.now()) {
  const at = c.kind === "once" ? c.at : now + dayMs;
  const d = new Date(at);
  return {
    kind: c.kind,
    days: c.kind === "weekly" ? c.days : [1],
    day: String(c.kind === "monthly" ? c.day : 1),
    minutes: String(c.kind === "every" ? c.minutes : 120),
    date: stamp(at),
    time:
      "time" in c
        ? c.time
        : c.kind === "once"
          ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
          : "09:00",
  };
}
export type TimeFields = ReturnType<typeof timeFields>;
export function cadenceOf(fields: TimeFields, now: number): Cadence | string {
  const { kind, days, time, date } = fields;
  const minutes = Number(fields.minutes);
  const day = Number(fields.day);
  if (kind === "every") return Cadence.safeParse({ kind, minutes }).data ?? text.range;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return text.chooseTime;
  if (kind === "daily") return { kind, time };
  if (kind === "weekly") return days.length ? { kind, time, days } : text.chooseDay;
  if (kind === "monthly") return Cadence.safeParse({ kind, time, day }).data ?? text.monthRange;
  const at = Date.parse(`${date}T${time}`);
  return at > now && stamp(at) === date ? { kind, at } : text.future;
}
type Prefill = { values: BlankValues; projectDir?: string; agentId?: string };
const fromTools = new WeakMap<Route, Prefill>();
export function openFromTool(toolId: string, input: Prefill) {
  const route = { page: "auto", toolId } as const;
  fromTools.set(route, structuredClone(input));
  go(route);
}
export const prefillFor = (route: Route) => fromTools.get(route);
export function filled(tool: Tool, values: BlankValues) {
  return Object.fromEntries(
    blanksOf(tool.manifest).map((blank) => [blank.name, reading(blank, values)]),
  );
}
export function titleOf(job?: Schedule) {
  return job?.work.kind === "text" &&
    job.title ===
      job.work.text
        .trim()
        .split(/[\r\n]/, 1)[0]
        ?.slice(0, 80)
        .toWellFormed()
    ? undefined
    : job?.title;
}

export function historyDate(at: number, now: number, clock: Intl.DateTimeFormat) {
  const d = new Date(at);
  const days = (calendarDay(at) - calendarDay(now)) / dayMs;
  const date =
    days === 0
      ? text.today
      : days === -1
        ? text.yesterday
        : text.monthDate(d.getMonth() + 1, d.getDate());
  return `${date} ${clock.format(at)}`;
}

const expanded = new WeakMap<Route, string>();
export function openHistory(scheduleId: string) {
  const route = { page: "auto" } as const;
  expanded.set(route, scheduleId);
  go(route);
}
export const historyFor = (route: Route) => expanded.get(route);
