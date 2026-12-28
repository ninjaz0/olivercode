import type { Schedule } from "@olivercode/contracts";
import { useCallback, useEffect } from "react";
import { useClient } from "../../app/client.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { blocked, label, problems } from "./shared/text.ts";

const seen = new Map<string, string>();
function firstNotice(job: Schedule) {
  const { scheduleId, problemId } = job;
  if (!job.problem || !problemId || seen.get(scheduleId) === problemId) return false;
  seen.set(scheduleId, problemId);
  const key = `schedule-problem:${scheduleId}`;
  try {
    if (localStorage.getItem(key) === problemId) return false;
    localStorage.setItem(key, problemId);
  } catch {
    /* In-memory deduplication still works without persistent storage. */
  }
  return true;
}

export function useScheduleNoticeSnapshot() {
  const toast = useToast();
  return useCallback(
    (jobs: Schedule[]) => {
      const fresh = jobs.filter(firstNotice);
      const job = fresh[0];
      if (!job?.problem) return;
      if (fresh.length > 1) return toast(blocked(fresh.length));
      const title = Array.from(label(job.title));
      const brief = title.length > 20 ? `${title.slice(0, 20).join("")}…` : title.join("");
      toast(`${brief} · ${problems[job.problem]}`);
    },
    [toast],
  );
}

// The shell owns the live subscription, even when the list is not mounted.
export function useScheduleNotices() {
  const { schedules } = useClient();
  const notify = useScheduleNoticeSnapshot();
  useEffect(
    () =>
      schedules.subscribe((event) => {
        if (event.type === "schedule" && event.schedule.problem) notify([event.schedule]);
      }),
    [schedules, notify],
  );
}
