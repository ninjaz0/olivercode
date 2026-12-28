import {
  type Cadence,
  calendarDay,
  calendarTime,
  type Schedule,
  scheduleTime,
} from "@olivercode/contracts";

export interface Clock {
  now(): number;
  refreshZone?(): void;
  after(ms: number, wake: () => Promise<void>): () => void;
}
export const systemClock: Clock = {
  now: Date.now,
  refreshZone() {
    // Ask Node to re-read the host zone without setting or overriding one.
    // This runs only in the desktop worker, never in the renderer.
    if (process.platform === "darwin" && process.env.TZ === undefined) delete process.env.TZ;
  },
  after(ms, wake) {
    const timer = setTimeout(wake, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

export const historyLimit = 200;
export function cursor(cadence: Cadence, nextAt?: number) {
  return {
    nextAt,
    day: nextAt !== undefined && "time" in cadence ? calendarDay(nextAt) : undefined,
  };
}

export function dueTimes(
  schedule: Pick<Schedule, "cadence" | "nextAt" | "enabled">,
  day: number | undefined,
  now: number,
  lastDueAt?: number,
) {
  const { cadence } = schedule;
  // Keep the next *unconsumed date* even on flights west and clock rollbacks.
  let first = day !== undefined && "time" in cadence ? calendarTime(cadence, day) : schedule.nextAt;
  const due: number[] = [];
  if (!schedule.enabled) return { ...cursor(cadence), due };
  // Crossing the international date line can move tomorrow's local time
  // to or before the last processed instant.
  if (first !== undefined && lastDueAt !== undefined && first <= lastDueAt)
    first = scheduleTime(cadence, lastDueAt);
  if (first === undefined || first > now) return { ...cursor(cadence, first), due };
  // Walk backwards from the newest due time. Years of missed five-minute
  // intervals take at most 200 steps and do not shift the interval's phase.
  const last =
    cadence.kind === "every"
      ? now - ((now - first) % (cadence.minutes * 60000))
      : scheduleTime(cadence, now + 1, -1);
  for (let at = last; at !== undefined && at >= first && due.length < historyLimit; ) {
    due.push(at);
    at = scheduleTime(cadence, at, -1);
  }
  return { ...cursor(cadence, scheduleTime(cadence, last ?? first)), due };
}
