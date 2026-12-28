import { randomUUID } from "node:crypto";
import {
  type Handlers,
  Schedule,
  ScheduleDraft,
  type ScheduleRun,
  type SchedulesApi,
  type Service,
  ServiceError,
  scheduleTime,
  type Task,
  upcomingTimes,
} from "@olivercode/contracts";
import {
  busy,
  check,
  dispatch,
  fixed,
  isProblem,
  matches,
  type Options,
  prepare,
  track,
  withProblem,
} from "./dispatch.ts";
import { annotate, RunText } from "./notes.ts";
import { reconcile } from "./queue.ts";
import { loadRecords, type RecordData, saveRecord } from "./storage.ts";
import { cursor, dueTimes, historyLimit } from "./timing.ts";

export { conditions } from "./condition.ts";
export { createFlows, type Flows } from "./flows/index.ts";
export { scratchFolders } from "./scratch.ts";
export { pendingSeeds } from "./storage.ts";
export { type Clock, systemClock } from "./timing.ts";
export type { Options as SchedulesOptions };

type Event = ReturnType<typeof SchedulesApi.events.parse>;
const interval = 30000;
const grace = 3 * 60000;
function reset(data: RecordData, now: number, enabled: boolean): RecordData {
  const { cadence } = data.schedule;
  const nextAt = enabled ? scheduleTime(cadence, Math.max(now, data.lastDueAt ?? 0)) : undefined;
  return {
    ...data,
    day: cursor(cadence, nextAt).day,
    schedule: { ...data.schedule, enabled: nextAt !== undefined, updatedAt: now, nextAt },
  };
}

function prepend(data: RecordData, added: ScheduleRun[]): RecordData {
  const retained = new Set(data.queued);
  if (data.enqueue) retained.add(data.enqueue.scheduled.runId);
  if (data.active) retained.add(data.active.runId);
  const all = [...added, ...data.runs];
  let slots = historyLimit - retained.size;
  const runs = all.filter((r) => retained.has(r.runId) || slots-- > 0);
  return { ...data, runs, schedule: { ...data.schedule, lastRun: runs[0] } };
}

function occurrence(scheduleId: string, dueAt: number, now: number, manual = false): ScheduleRun {
  return {
    runId: manual ? randomUUID() : `schedule:${scheduleId}:${dueAt}`,
    scheduleId,
    dueAt,
    manual,
    state: "missed",
    endedAt: now,
  };
}

export interface SchedulesService extends Service<typeof SchedulesApi> {
  start(): Promise<void>;
}
export function createSchedules(options: Options & { deferStart?: boolean }): SchedulesService {
  const { clock, engine, dir } = options;
  const listeners = new Set<(event: Event) => void>();
  const records = new Map<string, RecordData>();
  const tasks = new Map<string, Task>();
  const answers = new Map<string, RunText>();
  const watched = new Map<string, string>();
  const lanes = new Map<string, Promise<void>>();
  const failures = new Set<string>();
  const stopping = new AbortController();
  const binding = new Set<string>();
  let damaged = 0;
  let closing = false;
  let opening: Promise<void> | undefined;
  let unsubscribe: (() => void) | undefined;
  let cancel: (() => void) | undefined;
  let nextWake = Infinity;
  let maintenance = 0;
  let zone = "";
  const scheduled = new Set<string>();
  const waiting: (() => void)[] = [];
  let workers = 0;
  async function runLimited(work: () => Promise<void>) {
    if (workers >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
    else workers++;
    try {
      await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else workers--;
    }
  }
  function emit(event: Event) {
    for (const listener of listeners) {
      try {
        listener(structuredClone(event));
      } catch {
        /* A disconnected renderer cannot undo a committed change. */
      }
    }
  }
  function get(id: string) {
    const data = records.get(id);
    if (!data || data.removed) throw new ServiceError("not_found");
    return data;
  }

  // Serialize only changes to the same schedule. Preview and list never sit
  // behind tools preparing files, and unrelated schedules can make progress.
  function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (lanes.get(id) ?? Promise.resolve()).then(work);
    const end = () => {
      if (lanes.get(id) === tail) lanes.delete(id);
    };
    const tail = result.then(end, end);
    lanes.set(id, tail);
    return result;
  }
  function index(data: RecordData) {
    const id = data.schedule.scheduleId;
    const before = records.get(id);
    const previous = before?.active;
    if (previous && (data.removed || previous.runId !== data.active?.runId))
      answers.delete(previous.taskId);
    const ids = data.removed ? [] : [data.schedule.taskId, data.active?.taskId];
    for (const key of [before?.schedule.taskId, before?.active?.taskId]) {
      if (key && !ids.includes(key)) {
        watched.delete(key);
        tasks.delete(key);
      }
    }
    for (const key of ids) if (key) watched.set(key, id);
    records.set(id, data);
  }

  async function commit(data: RecordData, changed?: string) {
    const { schedule } = data;
    const id = schedule.scheduleId;
    await saveRecord(dir, data);
    failures.delete(id);
    index(data);
    if (data.removed) emit({ type: "removed", scheduleId: id });
    else {
      const run = changed && data.runs.find((r) => r.runId === changed);
      if (run) emit({ type: "run", run });
      emit({ type: "schedule", schedule });
      if (schedule.nextAt !== undefined && schedule.nextAt < nextWake && !scheduled.has(id)) arm();
    }
    return structuredClone(schedule);
  }
  async function settle(data: RecordData, task: Task | undefined) {
    if (!data.active || data.active.pending) return data;
    const id = data.active.runId;
    const old = data.runs.find((r) => r.runId === id);
    const next = await annotate(
      engine,
      track(data, task, clock.now()),
      data.active,
      task,
      answers.get(data.active.taskId),
    );
    const run = next.runs.find((r) => r.runId === id);
    if (
      next.active?.turnId === data.active.turnId &&
      old?.state === run?.state &&
      old?.reason === run?.reason &&
      old?.note === run?.note &&
      old?.entryId === run?.entryId
    )
      return data;
    await commit(next, id);
    return next;
  }
  async function checkTarget(data: RecordData) {
    const { schedule: job } = data;
    if (!job.taskId || !fixed(job)) return data;
    const current = tasks.get(job.taskId);
    if (!current) {
      const removed = { ...data, removed: { undoId: randomUUID(), at: clock.now() } };
      await commit(removed);
      return removed;
    }
    if (current.box === "archived" && (job.enabled || job.problem !== "target_archived")) {
      const stopped = withProblem(reset(data, clock.now(), false), "target_archived");
      await commit(stopped);
      return stopped;
    }
    return data;
  }

  async function refreshQueue(data: RecordData) {
    const updated = await reconcile(engine, data, clock.now());
    if (updated !== data) {
      const changed = updated.runs.find((r, i) => r !== data.runs[i]);
      await commit(updated, changed?.runId);
    }
    return updated;
  }
  function observe(taskId: string, task?: Task, queueChanged = false) {
    const id = watched.get(taskId);
    if (!id || closing) return;
    const old = tasks.get(taskId);
    if (task) tasks.set(taskId, task);
    else tasks.delete(taskId);
    if (
      !queueChanged &&
      task &&
      task.box === old?.box &&
      task.turnId === old?.turnId &&
      task.state === old.state &&
      task.pending === old.pending
    )
      return;
    const found = records.get(id);
    if (
      !found ||
      (!found.queued?.length && found.active?.taskId !== taskId && !fixed(found.schedule))
    )
      return;
    void serial(id, async () => {
      let data = records.get(id);
      if (!data || data.removed) return;
      if (data.schedule.taskId === taskId) data = await checkTarget(data);
      if (data.removed) return;
      if (data.queued?.length) data = await refreshQueue(data);
      if (
        data.active?.taskId === taskId &&
        (!task || !data.active.turnId || task.turnId === data.active.turnId)
      )
        await settle(data, task);
    }).catch(() => failures.add(id));
  }

  async function submit(data: RecordData, retry: boolean) {
    const active = data.active;
    if (!active?.pending || closing) return data;
    const result = await dispatch(options, data, () => tasks.get(active.taskId), retry);
    const task = tasks.get(active.taskId);
    const next =
      active.pending.kind === "send" && active.pending.previous === task?.turnId
        ? result
        : await annotate(engine, result, active, task, answers.get(active.taskId));
    if (next !== data) await commit(next, active.runId);
    return next;
  }

  async function submitQueue(data: RecordData) {
    const pending = data.enqueue;
    if (!pending || closing) return data;
    const runId = pending.scheduled.runId;
    let reason: string | undefined;
    try {
      const reply = await engine.request({
        type: "enqueue",
        ...pending,
        commandId: runId,
        queueId: runId,
      });
      if (reply.type !== "receipt" || reply.commandId !== runId) throw new Error("unavailable");
      if (reply.status !== "done") reason = "rejected";
    } catch (error) {
      const code =
        error instanceof ServiceError ? error.code : error instanceof Error ? error.message : "";
      if (
        ![
          "permission_changed",
          "task_changed",
          "archived",
          "changed",
          "unknown_task",
          "unsupported",
          "command_id_reused",
          "untrusted_project",
          "message_too_long",
          "invalid_transition",
        ].includes(code)
      )
        return data;
      reason = code === "permission_changed" ? code : "rejected";
    }
    const runs = data.runs.map(
      (r): ScheduleRun =>
        r.runId !== runId
          ? r
          : reason
            ? { ...r, state: "failed", taskId: undefined, reason, endedAt: clock.now() }
            : { ...r, reason: "enqueued" },
    );
    const next = {
      ...data,
      runs,
      schedule: { ...data.schedule, lastRun: runs[0] },
      enqueue: undefined,
      queued: reason ? data.queued : [...(data.queued ?? []), runId],
    };
    await commit(next, runId);
    if (reason) return next;
    try {
      return await refreshQueue(next);
    } catch {
      return next;
    }
  }

  async function attempt(data: RecordData, run: ScheduleRun) {
    const { schedule: job } = data;
    const task = job.taskId ? tasks.get(job.taskId) : undefined;
    const paused =
      task &&
      ["stopped", "interrupted", "login_required", "failed", "quota_exhausted"].includes(
        task.state,
      );
    const queuing =
      !!task &&
      job.mode !== "new" &&
      job.busyPolicy !== "skip" &&
      (!!data.active ||
        busy(task) ||
        !!data.queued?.length ||
        paused ||
        task.goal?.state === "paused");
    const blocked =
      data.enqueue ||
      data.active?.pending ||
      (!queuing && (data.active || data.queued?.length)) ||
      (queuing && (!matches(job, task) || (data.queued?.length ?? 0) >= 100));
    let reason = blocked ? "task_busy" : undefined;
    if (!reason && fixed(job) && job.taskId && task?.box === "archived") reason = "target_archived";
    if (!reason && !queuing && task && busy(task)) reason = "task_busy";
    if (!reason && job.condition) {
      reason = await check(options, job);
      if (!reason) {
        const approved = data.approved;
        const condition = options.condition;
        const command = job.condition;
        const dir = job.projectDir;
        if (
          !condition ||
          !approved ||
          approved.command !== command ||
          approved.projectDir !== dir ||
          (await condition.folderId(dir).catch(() => undefined)) !== approved.folderId
        )
          reason = "condition_changed";
        else {
          // Commit before starting the subprocess. A crash can lose its result,
          // but an arbitrary user command must never be run a second time.
          await commit(
            {
              ...prepend(data, [
                { ...run, state: "running", reason: "checking", endedAt: undefined },
              ]),
              checking: run.runId,
            },
            run.runId,
          );
          const result = await condition.run(dir, command, stopping.signal).catch(() => "failed");
          if (result !== "passed") reason = `condition_${result}`;
          else if ((await condition.folderId(dir).catch(() => undefined)) !== approved.folderId)
            reason = "condition_changed";
        }
      }
    }
    const result = reason ?? (await prepare(options, job, run.runId, task, queuing));
    if (typeof result === "string") {
      const state = result === "task_busy" || result === "condition_unmet" ? "skipped" : "failed";
      const next = prepend(isProblem(result) ? withProblem(data, result) : data, [
        { ...run, state, reason: result, endedAt: clock.now() },
      ]);
      await commit(next, run.runId);
      return next;
    }
    if (queuing && result.pending?.kind === "send" && result.pending.scheduled) {
      const { scheduled, text, previous } = result.pending;
      const next = prepend(
        {
          ...withProblem(data),
          enqueue: {
            taskId: result.taskId,
            targetTurnId: previous,
            text,
            scheduled,
            when:
              job.busyPolicy === "next_step" && job.mode !== "fresh" && task.state === "running"
                ? "next_step"
                : "next_turn",
          },
        },
        [
          {
            ...run,
            state: "running",
            reason: "confirming",
            taskId: task.taskId,
            endedAt: undefined,
          },
        ],
      );
      await commit(next, run.runId);
      return submitQueue(next);
    }
    const pending = prepend({ ...withProblem(data), active: result }, [
      {
        ...run,
        startedAt: clock.now(),
        endedAt: undefined,
        state: "running",
        taskId: result.taskId,
      },
    ]);
    await commit(pending, run.runId);
    return submit(pending, false);
  }

  async function advance(
    id: string,
    now: number,
    repair: boolean,
    tools: () => Promise<Set<string>>,
  ) {
    let data = records.get(id);
    if (!data || data.removed || closing) return;
    if (data.checking) {
      const runs = data.runs.map(
        (r): ScheduleRun =>
          r.runId === data?.checking
            ? { ...r, state: "failed", reason: "condition_interrupted", endedAt: now }
            : r,
      );
      const checking = data.checking;
      data = {
        ...data,
        runs,
        checking: undefined,
        schedule: { ...data.schedule, lastRun: runs[0] },
      };
      await commit(data, checking);
    }
    data = await checkTarget(data);
    if (data.removed || data.schedule.problem === "target_archived") return;
    if (repair && data.enqueue) data = await submitQueue(data);
    if (repair && data.queued?.length) data = await refreshQueue(data);
    if (data.active && repair) {
      data = data.active.pending
        ? await submit(data, true)
        : await settle(data, tasks.get(data.active.taskId));
    }
    if (closing || (!data.schedule.enabled && !data.schedule.problem)) return;
    const { schedule: job } = data;
    const { nextAt, day, due } = dueTimes(job, data.day, now, data.lastDueAt);
    const next = { ...data, day, schedule: { ...job, nextAt, enabled: nextAt !== undefined } };
    const newest = due[0];
    if (newest !== undefined) {
      const makeUp = job.catchUp || now - newest <= grace;
      const missed = due.slice(makeUp ? 1 : 0).map((at) => occurrence(id, at, now));
      const recorded = prepend({ ...next, lastDueAt: newest }, missed);
      if (makeUp) await attempt(recorded, occurrence(id, newest, now));
      else await commit(recorded, missed[0]?.runId);
      return;
    }
    let updated: RecordData = next;
    if (repair && job.problem) {
      const reason = await check(options, job);
      if (isProblem(reason)) updated = withProblem(next, reason);
      else if (reason !== "unavailable") {
        const missing = job.work.kind === "tool" && !(await tools()).has(job.work.toolId);
        updated = withProblem(next, missing ? "tool_missing" : undefined);
      }
    }
    if (updated.schedule.problem !== job.problem || nextAt !== job.nextAt) await commit(updated);
  }

  async function tick(first: boolean) {
    const now = clock.now();
    clock.refreshZone?.();
    const currentZone = `${Intl.DateTimeFormat().resolvedOptions().timeZone}:${new Date(now).getTimezoneOffset()}`;
    const changed = zone !== currentZone;
    zone = currentZone;
    const repair = first || now >= maintenance || now < maintenance - interval;
    if (repair) maintenance = now + interval;
    let catalog: Promise<Set<string>> | undefined;
    const tools = () =>
      (catalog ??= options.tools.list({}).then((r) => new Set(r.tools.map((t) => t.toolId))));
    const due: string[] = [];
    for (const [id, { schedule: s, active, removed, checking, enqueue, queued }] of records) {
      if (removed || scheduled.has(id)) continue;
      if (
        (s.enabled && (changed || (s.nextAt !== undefined && s.nextAt <= now))) ||
        (first && fixed(s)) ||
        (repair && (active || s.problem || checking || enqueue || queued?.length)) ||
        failures.has(id)
      )
        due.push(id);
    }
    // Don't let a single stuck request hold the clock. Each selected job owns
    // its place in its lane even while waiting for a file-pool slot.
    const batch = due.map((id) => {
      scheduled.add(id);
      return serial(id, () => runLimited(() => advance(id, now, repair || failures.has(id), tools)))
        .then(
          () => failures.delete(id),
          () => failures.add(id),
        )
        .finally(() => {
          scheduled.delete(id);
          const at = records.get(id)?.schedule.nextAt;
          if (at !== undefined && at < nextWake && !failures.has(id)) arm();
        });
    });
    arm();
    await Promise.all(batch);
  }

  function arm() {
    if (closing) return;
    cancel?.();
    const now = clock.now();
    let at = now + interval;
    for (const [id, { schedule: s, removed }] of records)
      if (
        !removed &&
        s.enabled &&
        s.nextAt !== undefined &&
        !failures.has(id) &&
        !scheduled.has(id)
      )
        at = Math.min(at, s.nextAt);
    const ms = Math.max(1, at - now);
    nextWake = now + ms;
    cancel = clock.after(ms, async () => {
      if (!closing) await tick(false);
    });
  }

  async function open() {
    const result = await loadRecords(dir, clock.now());
    if (closing) return;
    damaged += result.damaged;
    for (const data of result.records.values()) index(data);
    // Events can overtake a snapshot, including deletion of a task it still lists.
    let buffer: Map<string, Task | undefined> | undefined = new Map();
    unsubscribe = engine.subscribe((e) => {
      if (e.type === "entry") {
        const { taskId, turnId } = e.entry;
        const id = watched.get(taskId);
        const active = id && records.get(id)?.active;
        if (!active || active.taskId !== taskId || (active.turnId && active.turnId !== turnId))
          return;
        let text = answers.get(taskId);
        if (!text) {
          text = new RunText();
          answers.set(taskId, text);
        }
        text.append(e.entry);
        return;
      }
      if (e.type === "queue" && !buffer) {
        const task = tasks.get(e.taskId);
        if (task) observe(e.taskId, task, true);
        return;
      }
      if (e.type !== "task" && e.type !== "task_deleted") return;
      const task = e.type === "task" ? e.task : undefined;
      const id = e.type === "task" ? e.task.taskId : e.taskId;
      if (buffer) {
        if (watched.has(id)) buffer.set(id, task);
      } else observe(id, task);
    });
    if (watched.size) {
      const snapshot = await engine.request({ type: "tasks" });
      if (snapshot.type !== "tasks") throw new ServiceError("engine_unavailable");
      for (const task of snapshot.tasks)
        if (watched.has(task.taskId) && !buffer.has(task.taskId)) tasks.set(task.taskId, task);
      for (const [id, task] of buffer) if (task) tasks.set(id, task);
    }
    buffer = undefined;
    if (closing) return;
    void tick(true);
  }
  function start() {
    if (closing) return Promise.reject(new ServiceError("closed"));
    if (opening) return opening;
    cancel?.();
    opening = open().catch((error) => {
      unsubscribe?.();
      unsubscribe = undefined;
      records.clear();
      watched.clear();
      tasks.clear();
      answers.clear();
      opening = undefined;
      // A temporary read error at launch should heal without opening the page.
      if (!closing) cancel = clock.after(interval, () => start().catch(() => {}));
      throw error;
    });
    return opening;
  }
  async function change<T>(id: string, action: () => Promise<T>) {
    await start();
    if (closing) throw new ServiceError("closed");
    return serial(id, action);
  }

  const handlers: Handlers<typeof SchedulesApi> = {
    async preview({ cadence }) {
      return { times: upcomingTimes(cadence, clock.now()) };
    },
    async list() {
      await start();
      if (failures.size) throw new ServiceError("schedule_io");
      const schedules = [...records.values()]
        .filter((r) => !r.removed)
        .map((r) => r.schedule)
        .sort((a, b) => b.createdAt - a.createdAt);
      return { schedules: structuredClone(schedules), damaged };
    },
    async runs({ scheduleId, limit = historyLimit }) {
      return change(scheduleId, async () => ({
        runs: structuredClone(get(scheduleId).runs.slice(0, limit)),
      }));
    },
    save({ scheduleId, schedule }, original?: Schedule) {
      const id = scheduleId ?? randomUUID();
      return change(id, async () => {
        const old = scheduleId ? get(id) : undefined;
        // The in-process app caller supplies the schedule reviewed by the user.
        // Check again inside the write lane, and never grant a new condition here.
        if (
          original &&
          (!old || JSON.stringify(Schedule.parse(old.schedule)) !== JSON.stringify(original))
        )
          throw new ServiceError("changed");
        if (old?.active?.pending || old?.enqueue || old?.queued?.length)
          throw new ServiceError("schedule_pending");
        const draft = ScheduleDraft.parse(schedule);
        const { work } = draft;
        let approved: RecordData["approved"];
        if (original) {
          if (draft.condition !== original.condition || draft.projectDir !== original.projectDir)
            throw new ServiceError("changed");
          approved = old?.approved;
        } else if (draft.condition) {
          if (
            !options.condition ||
            (await check(options, {
              ...draft,
              title: "",
              scheduleId: id,
              createdAt: 0,
              updatedAt: 0,
              enabled: true,
            }))
          )
            throw new ServiceError("untrusted_project");
          const folderId = await options.condition.folderId(draft.projectDir);
          approved = { projectDir: draft.projectDir, command: draft.condition, folderId };
        }
        if (draft.targetTaskId && draft.mode === "new") throw new ServiceError("task_changed");
        let title = draft.title?.trim();
        if (!title && work.kind === "tool")
          title = (await options.tools.list({})).tools.find((t) => t.toolId === work.toolId)
            ?.manifest.name;
        if (!title && work.kind === "text")
          title = work.text
            .trim()
            .split(/[\r\n]/, 1)[0]
            ?.slice(0, 80)
            .toWellFormed();
        if (!title) throw new ServiceError("tool_missing");
        const now = clock.now();
        const before = old?.schedule;
        const same =
          before &&
          draft.mode !== "new" &&
          before.mode !== "new" &&
          draft.targetTaskId === before.targetTaskId &&
          before.agentId === draft.agentId &&
          before.projectDir === draft.projectDir &&
          before.modelId === draft.modelId &&
          (work.kind === "tool"
            ? before.work.kind === "tool" && before.work.toolId === work.toolId
            : before.work.kind === "text");
        const finished = before?.cadence.kind === "once" && before.cadence.at === old?.lastDueAt;
        const updated = reset(
          {
            version: 1,
            approved,
            lastDueAt: old?.lastDueAt,
            schedule: {
              ...draft,
              title,
              scheduleId: id,
              enabled: true,
              createdAt: before?.createdAt ?? now,
              updatedAt: now,
              taskId: draft.targetTaskId ?? (same ? before.taskId : undefined),
              lastRun: before?.lastRun,
            },
            runs: old?.runs ?? [],
            active: old?.active,
          },
          now,
          !before || before.enabled || finished,
        );
        if (draft.cadence.kind === "once" && draft.cadence.at <= Math.max(now, old?.lastDueAt ?? 0))
          throw new ServiceError("past_time");
        if (!draft.targetTaskId) return commit(updated);
        const key = draft.targetTaskId;
        if (binding.has(key) || (watched.has(key) && watched.get(key) !== id))
          throw new ServiceError("target_bound");
        binding.add(key);
        try {
          const snapshot = await engine.request({ type: "tasks" });
          const target = snapshot.type === "tasks" && snapshot.tasks.find((t) => t.taskId === key);
          if (!target || !matches(updated.schedule, target) || target.box === "archived")
            throw new ServiceError("task_changed");
          tasks.set(key, target);
          return await commit(updated);
        } finally {
          binding.delete(key);
        }
      });
    },
    setEnabled({ scheduleId: id, enabled }) {
      return change(id, async () => {
        const old = get(id);
        if (old.schedule.enabled === enabled) return structuredClone(old.schedule);
        if (old.active?.pending) throw new ServiceError("schedule_pending");
        if (
          enabled &&
          fixed(old.schedule) &&
          old.schedule.taskId &&
          tasks.get(old.schedule.taskId)?.box === "archived"
        )
          throw new ServiceError("target_archived");
        const data = reset(
          enabled && old.schedule.problem === "target_archived" ? withProblem(old) : old,
          clock.now(),
          enabled,
        );
        if (enabled && !data.schedule.enabled) throw new ServiceError("past_time");
        return commit(data);
      });
    },
    remove({ scheduleId: id }) {
      return change(id, async () => {
        const undoId = randomUUID();
        const old = get(id);
        if (old.active?.pending || old.enqueue) throw new ServiceError("schedule_pending");
        await commit({ ...old, removed: { undoId, at: clock.now() } });
        return { undoId };
      });
    },
    async restore({ undoId }) {
      await start();
      const item = [...records.values()].find((d) => d.removed?.undoId === undoId);
      if (!item) throw new ServiceError("not_found");
      const id = item.schedule.scheduleId;
      return change(id, async () => {
        const old = records.get(id);
        if (!old || old.removed?.undoId !== undoId) throw new ServiceError("not_found");
        let data = reset({ ...old, removed: undefined }, clock.now(), old.schedule.enabled);
        if (old.active || old.schedule.taskId) {
          const snapshot = await engine.request({ type: "tasks" });
          if (snapshot.type !== "tasks") throw new ServiceError("engine_unavailable");
          const task = snapshot.tasks.find(
            (t) => t.taskId === (old.active?.taskId ?? old.schedule.taskId),
          );
          if (!task && fixed(old.schedule) && old.schedule.taskId)
            throw new ServiceError("not_found");
          if (task) tasks.set(task.taskId, task);
          if (old.active)
            data = await annotate(engine, track(data, task, clock.now()), old.active, task);
        }
        return commit(data);
      });
    },
    runNow({ scheduleId: id }) {
      return change(id, async () => {
        const now = clock.now();
        const data = await attempt(get(id), occurrence(id, now, now, true));
        const run = data.runs[0];
        if (!run) throw new ServiceError("not_found");
        return structuredClone(run);
      });
    },
  };
  if (!options.deferStart) void start().catch(() => {});
  return {
    handlers,
    start,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      closing = true;
      stopping.abort();
      cancel?.();
      unsubscribe?.();
      await Promise.allSettled([opening, ...lanes.values()]);
      listeners.clear();
    },
  };
}
