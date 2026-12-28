import { randomUUID } from "node:crypto";
import type {
  Command,
  EnginePort,
  Handlers,
  Receipt,
  Schedule,
  ScheduleRun,
  Task,
  ToolsApi,
} from "@olivercode/contracts";
import { target } from "./queue.ts";
import type { Active, RecordData } from "./storage.ts";
import type { Clock } from "./timing.ts";

export interface Options {
  dir: string;
  clock: Clock;
  engine: EnginePort;
  tools: Pick<Handlers<typeof ToolsApi>, "prepare" | "list"> & {
    releaseSeed?(id: string): Promise<void>;
  };
  condition?: {
    folderId(dir: string): Promise<string>;
    run(
      dir: string,
      command: string,
      signal: AbortSignal,
    ): Promise<"passed" | "unmet" | "timeout" | "overflow" | "interrupted" | "failed">;
  };
  agentAvailable(id: string): boolean | "login_required";
}

export type Problem = NonNullable<Schedule["problem"]>;
export function withProblem(data: RecordData, problem?: Problem): RecordData {
  if (data.schedule.problem === problem) return data;
  return {
    ...data,
    schedule: { ...data.schedule, problem, problemId: problem && randomUUID() },
  };
}

function code(error: unknown) {
  if (error && typeof error === "object" && "code" in error) return error.code;
  return error instanceof Error ? error.message : undefined;
}
function problemFor(error: unknown): Problem | undefined {
  switch (error) {
    case "folder_missing":
    case "ENOENT":
    case "ENOTDIR":
      return "folder_missing";
    case "folder_changed":
    case "folder_not_selected":
    case "invalid_project":
    case "untrusted_project":
      return "untrusted";
    case "unknown_agent":
    case "not_installed":
    case "disabled":
      return "agent_missing";
    case "not_found":
      return "tool_missing";
  }
}

export async function check(options: Options, job: Schedule) {
  const available = options.agentAvailable(job.agentId);
  if (!available) return "agent_missing";
  if (available === "login_required") return available;
  try {
    const result = await options.engine.request({ type: "project", projectDir: job.projectDir });
    if (result.type !== "project") return "unavailable";
    if (result.missing) return "folder_missing";
    if (result.projectDir !== job.projectDir || !result.trusted) return "untrusted";
    if (result.recoveryPending) return "recovery_pending";
  } catch (error) {
    return problemFor(code(error)) ?? "unavailable";
  }
}

export function isProblem(reason: string | undefined): reason is Problem {
  return (
    reason === "agent_missing" ||
    reason === "tool_missing" ||
    reason === "folder_missing" ||
    reason === "target_archived" ||
    reason === "untrusted"
  );
}

export function busy(task: Task) {
  return (
    task.state === "running" ||
    task.state === "queued" ||
    task.state === "awaiting_approval" ||
    task.state === "awaiting_answer" ||
    !!task.planReady ||
    task.goal?.state === "active"
  );
}

export function fixed(job: Schedule) {
  return job.mode === "fresh" || !!job.targetTaskId;
}

export function matches(job: Schedule, task: Task) {
  return (
    task.projectDir === job.projectDir &&
    task.workDir === job.projectDir &&
    task.agentId === job.agentId &&
    !task.sideOf &&
    task.workspace.kind === "folder" &&
    (!task.scheduleId || task.scheduleId === job.scheduleId) &&
    (!job.modelId || !task.modelId || job.modelId === task.modelId)
  );
}

export async function prepare(
  options: Options,
  job: Schedule,
  runId: string,
  task?: Task,
  queuing = false,
): Promise<Active | string> {
  if (fixed(job) && job.taskId) {
    if (!task) return "task_deleted";
    if (task.box === "archived") return "target_archived";
    if (!matches(job, task)) return "task_changed";
  }
  if (!queuing && task && busy(task)) return "task_busy";
  const reason = await check(options, job);
  if (reason) return reason;
  const reuse = task && matches(job, task);
  let text: string;
  let seedId: string | undefined;
  if (job.work.kind === "tool") {
    try {
      const result = await options.tools.prepare({
        toolId: job.work.toolId,
        values: job.work.values,
      });
      if (result.seedId && (reuse || result.missing.length || !result.text.trim()))
        await options.tools.releaseSeed?.(result.seedId);
      if (result.missing.length || !result.text.trim()) return "missing_values";
      text = result.text;
      if (!reuse) seedId = result.seedId;
    } catch (error) {
      return code(error) === "not_found" ? "tool_missing" : "tool_unavailable";
    }
  } else text = job.work.text;
  if (reuse)
    return {
      runId,
      taskId: task.taskId,
      pending: { kind: "send", text, previous: task.turnId, scheduled: target(job, runId) },
    };
  return { runId, taskId: randomUUID(), pending: { kind: "create", text, seedId } };
}

function outcome(
  data: RecordData,
  active: Active,
  state: ScheduleRun["state"],
  at: number,
  reason?: string,
): RecordData {
  // A refused send has no turn. Linking it to the reused task would open an
  // unrelated user message, and a time spent checking permissions is not a run.
  const refused =
    active.pending && (state === "skipped" || (state === "failed" && reason !== "interrupted"));
  const runs = data.runs.map((r) =>
    r.runId === active.runId
      ? {
          ...r,
          ...(refused && { taskId: undefined, startedAt: undefined, entryId: undefined }),
          state,
          reason,
          note: undefined,
          endedAt: state === "running" || state === "waiting" ? undefined : at,
        }
      : r,
  );
  return {
    ...data,
    runs,
    schedule: { ...data.schedule, lastRun: runs[0] },
    active: state === "running" || state === "waiting" ? active : undefined,
  };
}

export function track(data: RecordData, task: Task | undefined, now: number): RecordData {
  const active = data.active;
  if (!active || active.pending) return data;
  if (!task) return outcome(data, active, "failed", now, "task_deleted");
  if (active.turnId && active.turnId !== task.turnId)
    return outcome(data, active, "failed", now, "turn_changed");
  const state = task.state;
  const at = task.endedAt ?? now;
  const watching = { ...active, turnId: task.turnId };
  if (state === "completed") return outcome(data, watching, "done", at);
  if (state === "awaiting_approval" || state === "awaiting_answer")
    return outcome(data, watching, "waiting", now, state);
  if (state === "running" || state === "queued") return outcome(data, watching, "running", now);
  const problem = problemFor(task.reason);
  const reason = state === "failed" ? (problem ?? "failed") : state;
  const failed = outcome(data, watching, "failed", at, reason);
  return problem ? withProblem(failed, problem) : failed;
}

async function request(
  engine: EnginePort,
  command: Extract<Command, { type: "create" | "send" | "set_box" | "set_permission" }>,
) {
  const reply = await engine.request(command);
  if (
    reply.type !== "receipt" ||
    reply.commandId !== command.commandId ||
    (reply.taskId && reply.taskId !== command.taskId)
  )
    throw new Error("invalid_receipt");
  return reply;
}

function accepted(
  data: RecordData,
  active: Active,
  task: Task | undefined,
  now: number,
  receipt?: Receipt,
) {
  const job = data.schedule;
  const started: RecordData = {
    ...data,
    active: { runId: active.runId, taskId: active.taskId },
    schedule: { ...job, taskId: job.mode !== "new" ? active.taskId : undefined },
  };
  if (task) return track(started, task, now);
  if (receipt?.status === "done") return outcome(started, active, "done", now);
  return started;
}

export async function dispatch(
  options: Options,
  data: RecordData,
  current: () => Task | undefined,
  retry: boolean,
) {
  const { engine, clock } = options;
  const { active, schedule: job } = data;
  if (!active?.pending) return data;
  const { pending, taskId, runId: commandId } = active;
  const fail = (reason: string) => {
    const result = outcome(
      data,
      active,
      reason === "task_busy" ? "skipped" : "failed",
      clock.now(),
      reason,
    );
    return isProblem(reason) ? withProblem(result, reason) : result;
  };
  const report = job.quiet ? "if_needed" : "always";
  try {
    // Only this create knows the freshly allocated ID. Recover from the task
    // even if its private seed has already been installed and reclaimed.
    const previous = current();
    if (retry && previous && pending.kind === "create") {
      if (!matches(job, previous)) return fail("task_changed");
      return accepted(data, active, previous, clock.now());
    }
    if (retry) {
      const reason = await check(options, job);
      if (reason) return reason === "unavailable" ? data : fail(reason);
    }
    if (pending.kind === "send") {
      const task = current();
      if (!task) return fail("task_deleted");
      if (fixed(job) && task.box === "archived") return fail("target_archived");
      if (!matches(job, task)) return fail("task_changed");
      // A new turn might have come from the user. Re-present the same command
      // to the engine, which checks its receipt before testing for a busy task.
      // Never change the box or permission of an intervening turn.
      const replay = retry && task.turnId !== pending.previous;
      if (replay) {
        if (task.box !== "active" || task.planReady || task.goal?.state === "active")
          return fail("task_changed");
        if (task.permission !== "ask" && task.permission !== job.permission)
          return fail("permission_changed");
      } else if (busy(task) || task.turnId !== pending.previous) return fail("task_busy");
      if (task.box !== "active") {
        const r = await request(engine, {
          type: "set_box",
          taskId,
          box: "active",
          commandId: `${commandId}:open`,
        });
        if (r.status !== "done") return fail("restore_failed");
      }
      // Never relax a stricter choice on the task, even when the tool or the
      // schedule suggested a different permission. "edit" and "auto" differ.
      if (task.permission !== job.permission && task.permission !== "ask") {
        const r = await request(engine, {
          type: "set_permission",
          taskId,
          permission: "ask",
          commandId: `${commandId}:ask`,
        });
        if (r.status !== "done") return fail("permission_changed");
      }
      const latest = current();
      if (!latest || !matches(job, latest)) return fail("task_changed");
      if ((!replay && busy(latest)) || latest.turnId !== task.turnId) return fail("task_busy");
      if (latest.permission !== "ask" && latest.permission !== job.permission)
        return fail("permission_changed");
    }
    const available = options.agentAvailable(job.agentId);
    if (available !== true) return fail(available || "agent_missing");
    const common = {
      taskId,
      commandId,
      text: pending.text,
      settings: job.settings,
      report,
    } as const;
    const reply = await request(
      engine,
      pending.kind === "create"
        ? {
            ...common,
            type: "create",
            projectDir: job.projectDir,
            agentId: job.agentId,
            title: job.title,
            modelId: job.modelId,
            permission: job.permission,
            seedId: pending.seedId,
            scheduleId: job.scheduleId,
          }
        : { ...common, type: "send", ...(pending.scheduled && { scheduled: pending.scheduled }) },
    );
    if (reply.status === "accepted" || reply.status === "done")
      return accepted(data, active, current(), clock.now(), reply);
    if (reply.error === "quota_exhausted" || reply.error === "login_required")
      return fail(reply.error);
    return fail(
      problemFor(reply.error) ?? (reply.status === "interrupted" ? "interrupted" : "rejected"),
    );
  } catch (error) {
    const reason = code(error);
    const problem = problemFor(reason);
    if (problem) return fail(problem);
    switch (reason) {
      case "permission_changed":
      case "task_changed":
        return fail(reason);
      case "task_busy":
      case "invalid_transition":
        return fail("task_busy");
      case "quota_exhausted":
      case "login_required":
      case "recovery_pending":
        return fail(reason);
      case "unsupported":
      case "unsupported_config":
      case "command_id_reused":
      case "seed_unavailable":
      case "archived":
      case "duplicate_task":
      case "unknown_task":
        return fail("rejected");
    }
    // Unknown delivery. Preserve the frozen command until a new receipt or a
    // committed task resolves it. No new ID or second tools.prepare on retry.
    return outcome(data, active, "running", clock.now(), "confirming");
  }
}
