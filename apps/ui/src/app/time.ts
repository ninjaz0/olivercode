import type { AppSettings, Task } from "@olivercode/contracts";
import { text } from "./text.ts";

type Clock = AppSettings["clock"];
function formatter(hour12: boolean) {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12 });
}
const clocks = {
  local: new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }),
  "12": formatter(true),
  "24": formatter(false),
};
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });

export function clock(time: number, mode: Clock) {
  return clocks[mode].format(time);
}

export function relative(time: number, mode: Clock, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return text.just;
  if (minutes < 60) return text.minutes(minutes);
  // Compare local calendar days, including weeks with a daylight saving change.
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (time >= +start) return clock(time, mode);
  if (time >= start.setDate(start.getDate() - 1)) return text.yesterday;
  if (time >= start.setDate(start.getDate() - 5)) return weekday.format(time);
  return text.monthDay(new Date(time));
}

export function taskTime(task: Task, mode: Clock, now = Date.now()) {
  if (task.box === "snoozed") {
    if (task.wakeOnQuota) return text.times.quota;
    return task.wakeAt !== undefined ? clock(task.wakeAt, mode) : text.times.never;
  }
  if (task.state !== "running") return relative(task.updatedAt, mode, now);
  const seconds = Math.max(0, Math.floor((now - (task.startedAt ?? task.createdAt)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
