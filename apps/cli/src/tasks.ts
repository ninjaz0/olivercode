import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  Answer,
  type AppClient,
  effectiveSettings,
  limitPermission,
  PermissionMode,
  type Response,
  ServiceError,
  type Task,
} from "@olivercode/contracts";

export type Result = { code: 0 | 1 | 2; value: unknown; text?: string };
export const ok = (value: unknown, text?: string): Result => ({ code: 0, value, text });
export const required = (v?: string) => {
  if (!v?.trim()) throw new ServiceError("invalid_arguments");
  return v;
};
export function json(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ServiceError("invalid_json");
  }
}
export async function pathOf(path: string) {
  try {
    return await realpath(path);
  } catch {
    throw new ServiceError("missing_folder");
  }
}
export function receipt(r: Response) {
  if (r.type !== "receipt") throw new ServiceError("invalid_response");
  if (r.status !== "accepted" && r.status !== "done")
    throw new ServiceError(r.error ?? "task_failed");
  return r;
}
export interface TaskOptions {
  project?: string;
  agent?: string;
  model?: string;
  permission?: string;
  copy?: boolean;
  wait?: boolean;
  stdin?: boolean;
}
const labels: Record<PermissionMode, string> = {
  ask: "每次都问",
  edit: "改文件不问",
  auto: "自动判断",
  all: "全部不问",
};
const states: Record<Task["state"], string> = {
  queued: "排队中",
  running: "正在做",
  awaiting_approval: "请到桌面查看并决定是否同意",
  awaiting_answer: "等你回答，请用 answer 回复",
  completed: "已完成",
  stopped: "已停止",
  failed: "失败，请在桌面查看任务详情",
  interrupted: "已中断，请在桌面确认进度后继续",
  login_required: "请到桌面登录 AI",
  quota_exhausted: "额度用完了，请等恢复后继续",
};
export async function taskAction(
  client: AppClient,
  args: string[],
  flags: TaskOptions,
  input: () => Promise<string>,
  progress: (message: string) => void,
): Promise<Result> {
  const [verb, id] = args;
  const commandId = randomUUID();
  const request = client.engine.request;
  async function message(words: string[]) {
    if (flags.stdin || words.length === 0 || words.join(" ") === "-")
      return required(await input());
    return required(words.join(" "));
  }
  async function task(taskId: string) {
    const items = await request({ type: "tasks" });
    if (items.type !== "tasks") throw new ServiceError("invalid_response");
    const item = items.tasks.find((t) => t.taskId === taskId && !t.sideOf);
    if (!item) throw new ServiceError("task_missing");
    return item;
  }
  async function wait(taskId: string, command?: string): Promise<Result> {
    let last = "";
    let turnId: string | undefined;
    for (;;) {
      const current = await task(taskId);
      if (turnId && current.turnId && turnId !== current.turnId)
        throw new ServiceError("turn_changed");
      turnId ??= current.turnId;
      const detail = current.progress?.label;
      const report = [taskId, states[current.state], detail].filter(Boolean).join("  ");
      if (last !== report) {
        progress(report);
        last = report;
      }
      if (current.state === "queued" || current.state === "running") {
        await delay(400);
        continue;
      }
      const state = current.state;
      const result = {
        taskId,
        commandId: command,
        turnId: current.turnId,
        state,
        reason: current.reason,
      };
      if (
        state === "awaiting_answer" ||
        state === "awaiting_approval" ||
        state === "login_required" ||
        current.planReady
      ) {
        const pending = await request({ type: "conversation", taskId, page: { limit: 10 } });
        if (pending.type !== "conversation") throw new ServiceError("invalid_response");
        const card = [...pending.entries, ...(pending.page?.pinned ?? [])].find(
          (e) => e.kind === "question" && e.question.status === "pending",
        );
        const question = card?.kind === "question" ? card.question : undefined;
        const text = current.planReady ? "请到桌面核对方案。" : states[state];
        return {
          code: 2,
          value: { ...result, question, pending: current.pending, hint: text },
          text: [text, question?.requestId, question?.message].filter(Boolean).join("  "),
        };
      }
      if (state !== "completed") return { code: 1, value: result, text: states[state] };
      let cursor: string | undefined;
      for (;;) {
        const page: Response = await request({
          type: "conversation",
          taskId,
          page: {
            limit: 60,
            cursor,
            direction: cursor ? "before" : undefined,
          },
        });
        if (page.type !== "conversation") throw new ServiceError("invalid_response");
        const entry = page.entries.findLast(
          (e) => e.turnId === current.turnId && e.kind === "message" && e.role === "assistant",
        );
        if (entry) {
          const reply = await request({ type: "reply", taskId, entryId: entry.entryId });
          if (reply.type !== "reply") throw new ServiceError("invalid_response");
          return ok({ ...result, text: reply.text }, reply.text);
        }
        const first = page.entries[0];
        if (
          !page.page?.older ||
          !first ||
          first.entryId === cursor ||
          first.turnId !== current.turnId
        )
          return ok({ ...result, text: "" }, "");
        cursor = first.entryId;
      }
    }
  }
  if (verb === "list") {
    const r = await request({ type: "tasks" });
    if (r.type !== "tasks") throw new ServiceError("invalid_response");
    const items = r.tasks.filter((t) => !t.sideOf);
    return ok(items, items.map((t) => [t.taskId, states[t.state], t.title].join("\t")).join("\n"));
  }
  if (verb === "run" || verb === "create") {
    const projectDir = await pathOf(flags.project ?? process.cwd());
    const project = await request({ type: "project", projectDir });
    if (project.type !== "project" || !project.trusted) throw new ServiceError("untrusted_project");
    const prefs = effectiveSettings(await client.settings.get({}), projectDir);
    const agents = await request({ type: "agents" });
    if (agents.type !== "agents") throw new ServiceError("invalid_response");
    const agentId =
      flags.agent ??
      prefs.agentId ??
      agents.agents.find((a) => a.status.installed !== false)?.status.agentId;
    if (!agentId) throw new ServiceError("agent_missing");
    // What the user chose for this project on the desktop. A flag can only be stricter.
    const permission = PermissionMode.safeParse(flags.permission ?? prefs.permission).data;
    if (!permission) throw new ServiceError("invalid_arguments");
    if (limitPermission(permission, prefs.permission) !== permission)
      throw new ServiceError("permission_wider");
    const taskId = randomUUID();
    const text = await message(args.slice(1));
    progress(`${projectDir}  ${agentId}  ${labels[permission]}  ${taskId}  ${commandId}`);
    receipt(
      await request({
        type: "create",
        commandId,
        taskId,
        text,
        agentId,
        projectDir,
        permission,
        modelId: flags.model ?? (!flags.agent ? (prefs.modelId ?? undefined) : undefined),
        copy: flags.copy ? {} : undefined,
      }),
    );
    return flags.wait ? wait(taskId, commandId) : ok({ taskId, commandId }, taskId);
  }
  const taskId = required(id);
  if (verb === "wait") return wait(taskId);
  const current = await task(taskId);
  if (verb === "show") return ok(await request({ type: "conversation", taskId }));
  if (verb === "permission" && !args[2])
    return ok({ taskId, permission: current.permission }, current.permission);
  if (
    verb === "send" &&
    ["awaiting_answer", "awaiting_approval", "login_required"].includes(current.state)
  )
    return wait(taskId);
  progress(`${taskId}  ${commandId}`);
  if (verb === "send") {
    receipt(await request({ type: "send", commandId, taskId, text: await message(args.slice(2)) }));
  } else if (verb === "answer") {
    const requestId = required(args[2]);
    const answer = Answer.nullable().safeParse(json(await message(args.slice(3))));
    if (!answer.success) throw new ServiceError("invalid_json");
    receipt(await request({ type: "answer", commandId, taskId, requestId, answer: answer.data }));
  } else if (verb === "stop") receipt(await request({ type: "stop", commandId, taskId }));
  else if (verb === "settle" || verb === "reopen")
    receipt(
      await request({
        type: "set_box",
        commandId,
        taskId,
        box: verb === "settle" ? "settled" : "active",
      }),
    );
  else if (verb === "permission" && args[2] === "ask")
    receipt(await request({ type: "set_permission", commandId, taskId, permission: "ask" }));
  else if (verb === "approve" || verb === "permission") throw new ServiceError("consent_required");
  else throw new ServiceError("invalid_arguments");
  return flags.wait && (verb === "send" || verb === "answer")
    ? wait(taskId, commandId)
    : ok({ taskId, commandId }, taskId);
}
