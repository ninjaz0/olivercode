import { createHash } from "node:crypto";
import type { FlowsApi, Handlers, SchedulesApi, Task } from "@olivercode/contracts";

// A task keeps its schedule id across manual follow-ups. Only a live dispatch
// receipt, bound to this exact command, can qualify for unattended access.
export async function dispatchedSecret(
  task: Task,
  commandId: string,
  schedules: Pick<Handlers<typeof SchedulesApi>, "list">,
  flows: Pick<Handlers<typeof FlowsApi>, "read">,
) {
  if (task.delegate || task.createdByApp) return;
  if (task.flowRunId) {
    const run = await flows.read({ runId: task.flowRunId });
    const receipt = run.receipts.find(
      (r) => r.state === "sent" && r.taskId === task.taskId && r.token === commandId,
    );
    if (!receipt || run.endedAt || run.ending || run.flow.projectDir !== task.projectDir) return;
    const step = run.flow.definition.steps.find((s) => s.id === receipt.stepId);
    if (step?.kind !== "ai") return;
    return {
      kind: "flow" as const,
      id: `${run.flowId}/${step.id}`,
      version: String(run.revision),
      title: `${run.flow.definition.title} · ${step.title}`,
    };
  }
  if (!task.scheduleId) return;
  const { schedules: jobs } = await schedules.list({});
  const job = jobs.find((j) => j.scheduleId === task.scheduleId);
  const run = job?.lastRun;
  if (
    !job ||
    !run ||
    run.runId !== commandId ||
    run.taskId !== task.taskId ||
    !["running", "waiting"].includes(run.state) ||
    job.projectDir !== task.projectDir ||
    job.agentId !== task.agentId
  )
    return;
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        job.updatedAt,
        job.work,
        job.settings,
        job.permission,
        job.modelId,
        job.targetTaskId,
      ]),
    )
    .digest("hex");
  return { kind: "schedule" as const, id: job.scheduleId, version, title: job.title };
}
