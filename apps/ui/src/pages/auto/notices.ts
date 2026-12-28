import type { Schedule } from "@olivercode/contracts";
import { useCallback, useEffect } from "react";
import { useClient } from "../../app/client.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { label } from "./model.ts";
import { problems, text } from "./text.ts";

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

// Can also be mounted by the app shell outside the scheduling page.
export function useScheduleNotices() {
  const { schedules } = useClient();
  const toast = useToast();
  const notify = useCallback(
    (jobs: Schedule[]) => {
      const fresh = jobs.filter(firstNotice);
      const job = fresh[0];
      if (!job?.problem) return;
      if (fresh.length > 1) return toast(text.blocked(fresh.length));
      const title = Array.from(label(job.title));
      const brief = title.length > 20 ? `${title.slice(0, 20).join("")}…` : title.join("");
      toast(`${brief} · ${problems[job.problem]}`);
    },
    [toast],
  );
  useEffect(
    () =>
      schedules.subscribe((event) => {
        if (event.type === "schedule" && event.schedule.problem) notify([event.schedule]);
      }),
    [schedules, notify],
  );
  return notify;
}
