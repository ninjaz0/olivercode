import type { EnginePort, Schedule, ScheduledDelivery, ScheduleRun } from "@olivercode/contracts";
import { RunText, sentence } from "./notes.ts";
import type { RecordData } from "./storage.ts";

export function target(job: Schedule, runId: string): ScheduledDelivery {
  const { scheduleId, agentId, permission, projectDir, quiet } = job;
  return {
    scheduleId,
    runId,
    projectDir,
    agentId,
    permission,
    quiet,
    fresh: job.mode === "fresh",
    ...(job.modelId && { modelId: job.modelId }),
  };
}

// The durable queue and its delivered message share the run ID. Never assume
// that the next task update, or even a message with identical text, is ours.
export async function reconcile(engine: EnginePort, data: RecordData, now: number) {
  const { queued, schedule } = data;
  if (!queued?.length || !schedule.taskId) return data;
  const live = await engine.request({ type: "conversation", taskId: schedule.taskId });
  if (live.type !== "conversation") throw new Error("unavailable");
  const messages = new Map(live.queue.map((m) => [m.queueId, m]));
  const entries = new Map<string, (typeof live.entries)[number]>();
  for (const e of live.entries)
    if (e.kind === "message" && e.scheduleRunId) entries.set(e.scheduleRunId, e);
  const turns = new Map(live.turns.map((t) => [t.turnId, t]));
  const texts = new Map<string, RunText>();
  const remaining = new Set(queued);
  const runs = data.runs.map((r): ScheduleRun => {
    if (!remaining.has(r.runId)) return r;
    const message = messages.get(r.runId);
    if (message) {
      const reason = message.uncertain
        ? "queue_uncertain"
        : message.paused
          ? "queue_paused"
          : "enqueued";
      return reason === r.reason
        ? r
        : { ...r, reason, state: message.paused ? "waiting" : "running" };
    }
    const entry = entries.get(r.runId);
    const turn = entry && turns.get(entry.turnId);
    if (!entry || !turn) {
      remaining.delete(r.runId);
      return { ...r, state: "skipped", reason: "queue_removed", endedAt: now, taskId: undefined };
    }
    const { state } = turn;
    const current = turn.turnId === live.task.turnId;
    const base = { ...r, entryId: entry.entryId, startedAt: entry.at };
    if (state === "running" || state === "queued")
      return { ...base, state: "running", reason: undefined, note: undefined };
    if (state === "awaiting_approval" || state === "awaiting_answer")
      return {
        ...base,
        state: "waiting",
        reason: state,
        note: current ? sentence(live.task.pending ?? "") : undefined,
      };
    remaining.delete(r.runId);
    const endedAt = turn.endedAt ?? now;
    if (state !== "completed")
      return { ...base, state: "failed", reason: state, note: undefined, endedAt };
    if (!texts.size) {
      for (const item of entries.values())
        if (turns.has(item.turnId)) texts.set(item.turnId, new RunText());
      for (const e of live.entries) texts.get(e.turnId)?.append(e);
    }
    return {
      ...base,
      state: "done",
      endedAt,
      reason: undefined,
      note: turn.nothingToReport ? "没什么事" : sentence(texts.get(turn.turnId)?.answer ?? ""),
    };
  });
  if (JSON.stringify(runs) === JSON.stringify(data.runs)) return data;
  return { ...data, queued: [...remaining], runs, schedule: { ...schedule, lastRun: runs[0] } };
}
