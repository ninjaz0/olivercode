import {
  type AppClient,
  type Cadence,
  Schedule,
  ScheduleDraft,
  type ScheduleRun,
  ServiceError,
  scheduleTime,
  upcomingTimes,
} from "@olivercode/contracts";
import { go } from "../app/route.ts";
import { openHistory } from "../pages/auto/model.ts";
import { text } from "../pages/auto/text.ts";

const id = () => crypto.randomUUID();
type Event = Parameters<Parameters<AppClient["schedules"]["subscribe"]>[0]>[0];

export function schedulesMock(): AppClient["schedules"] {
  const params = new URLSearchParams(globalThis.location?.search);
  const mac = params.get("os") === "mac";
  const problem = Schedule.shape.problem.safeParse(params.get("problem")).data;
  const items = new Map<string, Schedule>();
  const history = new Map<string, ScheduleRun[]>();
  const removed = new Map<string, Schedule>();
  const listeners = new Set<(event: Event) => void>();
  const now = Date.now();
  const cadences: Cadence[] = [
    { kind: "daily", time: "08:30" },
    { kind: "weekly", days: [1], time: "09:00" },
    { kind: "monthly", day: 28, time: "18:00" },
  ];
  if (!params.has("empty")) {
    for (const [i, { title, folder }] of text.sample.entries()) {
      const cadence = cadences[i];
      if (!cadence) continue;
      const scheduleId = `j${i + 1}`;
      const dueAt = scheduleTime(cadence, now, -1) ?? now;
      const lastRun: ScheduleRun = {
        scheduleId,
        runId: id(),
        state: "done",
        dueAt,
        startedAt: dueAt,
        endedAt: Math.min(now, dueAt + (i === 1 ? 4 : 1) * 60000),
        manual: false,
      };
      const job = Schedule.parse({
        scheduleId,
        title,
        work: { kind: "text", text: title },
        createdAt: dueAt - 86400000,
        updatedAt: dueAt,
        agentId: i === 1 ? "codex" : "claude",
        projectDir: mac ? `/文稿/${folder}` : `D:\\${folder}`,
        cadence,
        mode: i === 0 ? "same" : "new",
        enabled: i !== 2,
        problem: i === 0 ? problem : undefined,
        problemId: i === 0 && problem ? `demo-${problem}` : undefined,
        nextAt: i === 2 ? undefined : scheduleTime(cadence, now),
        lastRun,
      });
      items.set(scheduleId, job);
      history.set(scheduleId, [lastRun]);
    }
  }
  if (params.get("scene") === "jobh" && items.has("j1")) {
    const job = get("j1");
    const samples = [
      text.orderExample,
      text.nothing,
      undefined,
      text.editExample,
      text.earlierExample,
    ];
    const runs: ScheduleRun[] = samples.map((note, i) => {
      const day = new Date(now);
      const dueAt = +new Date(day.getFullYear(), day.getMonth(), day.getDate() - i, 8, 30);
      const missed = i === 2;
      const waiting = i === 3;
      return {
        scheduleId: job.scheduleId,
        runId: id(),
        manual: false,
        dueAt,
        startedAt: missed ? undefined : dueAt,
        endedAt: waiting ? undefined : dueAt + (i === 0 ? 64 : i === 1 ? 38 : 58) * 1000,
        state: missed ? "missed" : waiting ? "waiting" : "done",
        reason: waiting ? "awaiting_approval" : undefined,
        note,
        taskId: missed ? undefined : waiting ? "inv" : "done",
      };
    });
    job.lastRun = runs[0];
    history.set(job.scheduleId, runs);
    openHistory(job.scheduleId);
  }
  if (params.get("scene") === "jobed") go({ page: "auto", editId: "j1" });
  function emit(event: Event) {
    for (const listener of listeners) listener(structuredClone(event));
  }
  function get(scheduleId: string) {
    const job = items.get(scheduleId);
    if (!job) throw new ServiceError("not_found");
    return job;
  }
  function publish(job: Schedule) {
    items.set(job.scheduleId, job);
    emit({ type: "schedule", schedule: job });
    return structuredClone(job);
  }
  function reset(job: Schedule, enabled: boolean) {
    const updatedAt = Date.now();
    const nextAt = enabled ? scheduleTime(job.cadence, updatedAt) : undefined;
    if (enabled && nextAt === undefined) throw new ServiceError("past_time");
    return publish({ ...job, enabled, nextAt, updatedAt });
  }
  function record(job: Schedule, run: ScheduleRun) {
    const prev = history.get(job.scheduleId) ?? [];
    const runs = prev.some((r) => r.runId === run.runId)
      ? prev.map((r) => (r.runId === run.runId ? run : r))
      : [run, ...prev].slice(0, 200);
    history.set(job.scheduleId, runs);
    emit({ type: "run", run });
    publish({ ...job, lastRun: runs[0] });
    return structuredClone(run);
  }
  let fail = params.get("failure") === "schedules";
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    async list() {
      if (fail) {
        queueMicrotask(() => {
          fail = false;
        });
        throw new ServiceError("schedule_io");
      }
      return { schedules: structuredClone([...items.values()]) };
    },
    async save({ scheduleId, schedule }) {
      const draft = ScheduleDraft.parse(schedule);
      const previous = scheduleId ? get(scheduleId) : undefined;
      const title =
        draft.title?.trim() ??
        (draft.work.kind === "text"
          ? draft.work.text
              .trim()
              .split(/[\r\n]/, 1)[0]
              ?.slice(0, 80)
              .toWellFormed()
          : text.title);
      return reset(
        Schedule.parse({
          ...draft,
          title,
          scheduleId: scheduleId ?? id(),
          enabled: true,
          createdAt: previous?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
          lastRun: previous?.lastRun,
        }),
        previous?.enabled ?? true,
      );
    },
    async setEnabled({ scheduleId, enabled }) {
      return reset(get(scheduleId), enabled);
    },
    async remove({ scheduleId }) {
      const undoId = id();
      removed.set(undoId, get(scheduleId));
      items.delete(scheduleId);
      emit({ type: "removed", scheduleId });
      return { undoId };
    },
    async restore({ undoId }) {
      const job = removed.get(undoId);
      if (!job) throw new ServiceError("not_found");
      removed.delete(undoId);
      const expired = job.cadence.kind === "once" && job.cadence.at <= Date.now();
      return reset(job, job.enabled && !expired);
    },
    async runNow({ scheduleId }) {
      const job = { ...get(scheduleId), problem: undefined, problemId: undefined };
      const dueAt = Date.now();
      const run = { scheduleId, runId: id(), manual: true, dueAt };
      if (history.get(scheduleId)?.some((r) => r.state === "running"))
        return record(job, { ...run, state: "skipped", reason: "task_busy", endedAt: dueAt });
      const pending = record(job, { ...run, state: "running", startedAt: dueAt });
      setTimeout(() => {
        const next =
          items.get(scheduleId) ?? [...removed.values()].find((j) => j.scheduleId === scheduleId);
        if (!next) return;
        const ended = { ...pending, state: "done", endedAt: Date.now() } as const;
        if (items.has(scheduleId)) record(next, ended);
        else {
          const runs =
            history.get(scheduleId)?.map((r) => (r.runId === ended.runId ? ended : r)) ?? [];
          history.set(scheduleId, runs);
          next.lastRun = runs[0];
        }
      }, 800);
      return pending;
    },
    async runs({ scheduleId, limit = 200 }) {
      get(scheduleId);
      return { runs: structuredClone(history.get(scheduleId)?.slice(0, limit) ?? []) };
    },
    async preview({ cadence }) {
      return { times: upcomingTimes(cadence, Date.now()) };
    },
  };
}
