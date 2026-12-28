import { randomUUID } from "node:crypto";
import type { Computer } from "@olivercode/contracts";
import {
  type ActionScope,
  type AppCall,
  type AppServices,
  appPermission,
  listPage,
  refuse,
  stale,
  untrusted,
} from "@olivercode/mcp";
import type { Ledger } from "./ledger.ts";

type Call = Extract<
  AppCall,
  {
    name:
      | "list_computers"
      | "computer_projects"
      | "computer_progress"
      | "dispatch_task"
      | "propose_move";
  }
>;
function can(p: Computer) {
  const { grant } = p;
  const dispatch =
    !grant?.taskIds &&
    !!grant?.permissions.includes("compose") &&
    grant.permissions.includes("progress") &&
    p.features.includes("capacity");
  return {
    dispatch,
    move: dispatch && !!grant?.permissions.includes("transfer") && p.features.includes("transfer"),
    progress: !!grant?.permissions.includes("progress"),
  };
}

// The tool has no generic access to visit(), route configuration or transfer bytes.
// An approval belongs to the task, a specific device grant and its current revision.
export async function computerAction(
  call: Call,
  scope: ActionScope,
  api: NonNullable<AppServices["computers"]>,
  ledger: Ledger,
) {
  const { task, ask, guard, signal } = scope;
  if (
    task.peerDevice ||
    task.transfer ||
    task.scheduleId ||
    task.sideOf ||
    task.flowRunId ||
    task.delegate
  )
    refuse(stale);
  if (call.name === "list_computers") {
    await ask({
      title: "让这个任务查看已连接的电脑",
      detail: "只看电脑名称、编号、连接状态和可用操作。",
      projectRead: true,
      remember: "computer-list",
      desktopOnly: true,
    });
    const { computers } = await api.overview({});
    guard();
    return listPage(
      computers.map((p) => ({ hostId: p.hostId, name: p.name, status: p.status, ...can(p) })),
      call.args.offset,
      call.args.part,
    );
  }
  const { hostId } = call.args;
  const peer = (await api.overview({})).computers.find((p) => p.hostId === hostId);
  if (peer?.status !== "online" || !peer.grant) refuse("这台电脑不在线，请先查看 list_computers。");
  const { deviceId, revision } = peer.grant;
  const label = `${peer.name} · ${hostId.slice(0, 4)}`;
  const valid = async () => {
    guard();
    signal.throwIfAborted();
    const live = await api.refresh({ hostId });
    guard();
    if (
      live.status !== "online" ||
      live.grant?.deviceId !== deviceId ||
      live.grant?.revision !== revision
    )
      refuse(stale);
    return live;
  };
  const read = async (detail: string) => {
    await ask({
      title: `让这个任务查看「${label}」`,
      detail,
      remember: JSON.stringify([hostId, deviceId, revision]),
      projectRead: true,
      desktopOnly: true,
    });
    return valid();
  };
  if (call.name === "computer_progress") {
    if (!can(peer).progress) refuse("对方没有允许查看进度。");
    const live = await read("只看获准的任务标题、项目和进度，不读对话和文件。");
    return listPage(
      live.tasks
        .filter((t) => !call.args.taskId || call.args.taskId === t.taskId)
        .map(({ taskId, title, projectName, state, progress, updatedAt }) => ({
          hostId,
          taskId,
          title,
          projectName,
          state,
          progress,
          updatedAt,
        })),
      call.args.offset,
      call.args.part,
    );
  }
  if (call.name === "propose_move") {
    if (!can(peer).move) refuse("请先由目标电脑允许接收搬来的任务。");
    await ask({
      title: `建议把当前任务搬到「${label}」`,
      detail: "本轮结束后由你选择文件、核对摘要并确认。继续发消息会取消建议。",
      desktopOnly: true,
      external: true,
    });
    await valid();
    ledger.db.transaction(() => {
      guard();
      const latest = ledger.task(task.taskId);
      if (latest.turnId !== task.turnId) refuse(stale);
      ledger.saveTask({
        ...latest,
        moveProposal: { hostId, deviceId, name: peer.name, turnId: task.turnId },
      });
    });
    return { status: "proposed", next: "结束当前轮，等用户在原任务里核对并确认。" };
  }
  if (!can(peer).dispatch) refuse("对方没有允许派新任务，或需要更新。");
  if (call.name === "computer_projects") await read("只看可派任务的项目和可用 AI 名称及编号。");
  else await valid();
  const projects = await api.visit({ hostId, call: { type: "projects" } });
  if (projects.type !== "projects") refuse(stale);
  if (call.name === "computer_projects")
    return listPage(projects.projects, call.args.offset, call.args.part);
  const { projectId, agentId, text, copy } = call.args;
  const project = projects.projects.find((p) => p.projectId === projectId);
  const agent = project?.agents.find((a) => a.agentId === agentId);
  if (!project || !agent) refuse("请先用 computer_projects 核对目标项目和 AI。");
  await ask({
    title: `派新任务到「${label}」`,
    detail: `${project.name} · ${projectId} · ${agent.name} · ${copy ? "单独一份" : "项目原目录"} · 每次都问\n${text}`,
    external: true,
    desktopOnly: true,
  });
  const live = await valid();
  if (live.unconfirmed?.length) refuse("有未确认的操作，请先到电脑列表查回执。");
  const commandId = randomUUID();
  guard();
  try {
    const result = await api.visit({
      hostId,
      call: {
        type: "create",
        projectId,
        agentId,
        permission: appPermission(task.permission, "ask"),
        commandId,
        copy,
        text,
      },
    });
    if (result.type === "receipt") {
      const { taskId, turnId, status } = result;
      if (taskId && turnId && ["accepted", "done"].includes(status)) {
        ledger.db.transaction(() => {
          const current = ledger.db.get("tasks", task.taskId);
          if (!current || current.turnId !== task.turnId || current.transfer) return;
          const peerJobs = [
            ...(current.peerJobs ?? []),
            { hostId, deviceId, commandId, taskId, turnId },
          ];
          ledger.saveTask({ ...current, peerJobs });
        });
      }
      return untrusted({ hostId, commandId, taskId, turnId, status });
    }
    return { status: "rejected", hostId };
  } catch {
    // Remember an uncertain result for this turn, just like a positive receipt.
    return { hostId, commandId, status: "unknown", next: "不要重复派发，请用户在该电脑查回执。" };
  }
}
