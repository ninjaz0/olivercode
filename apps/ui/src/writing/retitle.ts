import type { NativeEnginePort, Task } from "@olivercode/contracts";
import { command, failure } from "../app/commands.ts";
import { query } from "../app/workflows.ts";
import { problem, w } from "./text.ts";

const running = new WeakMap<NativeEnginePort, Set<string>>();

// Fetch just the initial request. Later turns and attachments are not part of a title job.
async function one(engine: NativeEnginePort, task: Task) {
  const { taskId, projectDir } = task;
  const revision = task.sidebarRevision ?? 0;
  const before = await query(engine, {
    type: "conversation",
    taskId,
    page: { limit: 1, byteLimit: 4096 },
  });
  if (
    before.task.projectDir !== projectDir ||
    before.task.title !== task.title ||
    (before.task.sidebarRevision ?? 0) !== revision
  )
    return w.stale;
  // The engine includes firstPrompt only if the first request is outside the page.
  const first = before.entries[0];
  const only =
    first?.kind === "message" && first.role === "user" && !before.page?.older
      ? first.text
      : undefined;
  const input = (before.page?.firstPrompt ?? only)?.trim() || task.title;
  if (!input) return w.unchanged;
  const requestId = crypto.randomUUID();
  const result = await query(engine, {
    type: "generate_text",
    purpose: "title",
    requestId,
    input,
    projectDir,
  });
  if (result.requestId !== requestId || result.source !== "model" || !result.text.trim())
    return problem(result.reason);
  if (result.text === task.title) return w.same;
  await command(engine, { type: "rename", taskId, title: result.text, expectedRevision: revision });
}

// Serialize a selection to respect the existing small-job queue, including its daily budget.
// Leave the sidebar usable. A rename from another window must win while a model is busy.
export async function retitle(engine: NativeEnginePort, tasks: Task[]) {
  const pending = running.get(engine) ?? new Set<string>();
  running.set(engine, pending);
  const done: Task[] = [];
  const errors = new Set<string>();
  const selected = tasks.filter(({ taskId }) => {
    if (pending.has(taskId)) {
      errors.add(w.pending);
      return false;
    }
    pending.add(taskId);
    return true;
  });
  for (const task of selected) {
    try {
      const reason = await one(engine, task);
      if (reason) errors.add(reason);
      else done.push(task);
    } catch (e) {
      errors.add(failure(e, w.unchanged));
    } finally {
      pending.delete(task.taskId);
    }
  }
  return { done, error: [...errors].join(" ") };
}
