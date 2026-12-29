import {
  type ConnectContext,
  type EngineEvent,
  type EngineRequest,
  type IssueLink,
  type IssueScope,
  type IssueStatus,
  issueId,
  type Response,
  ServiceError,
  type Task,
  type TerminalInfo,
} from "@olivercode/contracts";
import type { Call, Push } from "../wire.ts";

import { WindowVoice } from "./voice.ts";

const denied = () => {
  throw new ServiceError("access_denied");
};
const engineActions = new Set([
  "conversation",
  "changes",
  "diff",
  "task_changes",
  "task_diff",
  "find",
  "reply",
  "output",
  "context_info",
  "draft",
  "prompt_history",
  "suggest_prompt",
  "undo_preview",
  "send",
  "continue",
  "approve",
  "answer",
  "stop",
  "stop_command",
  "detach_commands",
  "enqueue",
  "edit_queued",
  "send_queued",
  "remove_queued",
  "steer",
  "set_goal",
  "pause_goal",
  "skip_backup",
  "dismiss_plan",
  "accept_plan",
  "set_config",
  "set_permission",
  "set_auto_resume",
  "clear_context",
  "compact",
  "switch_agent",
  "ask_side",
  "undo",
  "redo",
  "rewind",
  "rename",
  "pin",
  "mark_read",
  "set_box",
  "branch",
]);
export class Scope {
  readonly voice = new WindowVoice();
  readonly taskId: string;
  private tasks: ReadonlyMap<string, Task>;
  private terminals: ReadonlyMap<string, TerminalInfo>;
  constructor(
    taskId: string,
    tasks: ReadonlyMap<string, Task>,
    terminals: ReadonlyMap<string, TerminalInfo>,
  ) {
    this.taskId = taskId;
    this.tasks = tasks;
    this.terminals = terminals;
  }
  owns(id?: string) {
    return !!id && (id === this.taskId || this.tasks.get(id)?.sideOf === this.taskId);
  }
  private terminal(id?: string) {
    const info = id && this.terminals.get(id);
    return (
      !!info &&
      !info.loginAgentId &&
      info.taskId === this.taskId &&
      info.projectDir === this.tasks.get(this.taskId)?.workDir
    );
  }
  private event(e: EngineEvent): EngineEvent {
    const id =
      e.type === "task"
        ? e.task.taskId
        : e.type === "turn"
          ? e.turn.taskId
          : e.type === "entry"
            ? e.entry.taskId
            : e.type === "receipt"
              ? e.receipt.taskId
              : "taskId" in e
                ? e.taskId
                : undefined;
    if (
      this.owns(id) ||
      e.type === "agent" ||
      e.type === "agent_removed" ||
      (e.type === "project" && e.projectDir === this.tasks.get(this.taskId)?.projectDir)
    )
      return e;
    // AppStore requires a contiguous cursor, including during replay. A receipt
    // with no command data advances the cursor without retaining unrelated rows.
    return {
      type: "receipt",
      seq: e.seq,
      at: e.at,
      receipt: { type: "receipt", commandId: "window-cursor", status: "done" },
    };
  }
  push(push: Push): Push | undefined {
    const { service, event } = push;
    if (service === "engine") return { service, event: this.event(event as EngineEvent) };
    if (service === "speech") return this.voice.push(push);
    if (["settings", "connect", "tools", "issues"].includes(service)) return push;
    if (service === "shell") {
      const e = event as {
        type: string;
        taskId?: string;
        state?: { taskId?: string; testing?: boolean };
      };
      if ((e.type === "browser" || e.type === "device") && e.taskId === this.taskId) return push;
      if (e.type === "preview" && e.state?.testing && e.state.taskId === this.taskId) return push;
    }
    if (service === "terminal") {
      const e = event as { terminalId?: string; terminal?: TerminalInfo };
      if (this.terminal(e.terminalId ?? e.terminal?.terminalId)) return push;
    }
    if (
      service === "files" &&
      (event as { projectDir?: string }).projectDir === this.tasks.get(this.taskId)?.workDir
    )
      return push;
    if (service === "shell" && (event as { type: string }).type === "system_theme") return push;
    if (service === "forge" && (event as { type: string }).type === "links") return push;
  }
  async call(call: Call, dispatch: (c: Call) => Promise<unknown>): Promise<unknown> {
    const { service, method, input } = call;
    const task = this.tasks.get(this.taskId);
    if (!task) return denied();
    const { projectDir, workDir, taskId, terminalId } = input as {
      projectDir?: string;
      workDir?: string;
      taskId?: string;
      terminalId?: string;
    };
    if (service === "engine") {
      const q = input as EngineRequest;
      if (
        q.type === "projects" ||
        q.type === "groups" ||
        q.type === "tasks" ||
        q.type === "events"
      ) {
        const result = (await dispatch(call)) as Response;
        switch (result.type) {
          case "events":
            return { ...result, events: result.events.map((e) => this.event(e)) };
          case "tasks":
            return { ...result, tasks: result.tasks.filter((t) => this.owns(t.taskId)) };
          case "groups":
            return { ...result, groups: result.groups.filter((g) => g.groupId === task.groupId) };
          case "projects":
            return {
              ...result,
              projects: result.projects.filter((p) => p.projectDir === task.projectDir),
            };
          default:
            return denied();
        }
      }
      if (
        q.type === "agents" ||
        (q.type === "generate_text" && q.purpose === "speech") ||
        q.type === "snooze_times" ||
        (q.type === "project" && (projectDir === task.projectDir || projectDir === task.workDir)) ||
        (engineActions.has(q.type) && this.owns(taskId))
      )
        return dispatch(call);
    }
    if (service === "terminal") {
      if (method === "list" && projectDir === task.workDir) {
        const list = (await dispatch(call)) as { terminals: TerminalInfo[] };
        return { terminals: list.terminals.filter((t) => this.terminal(t.terminalId)) };
      }
      if (
        method === "shells" ||
        (["create", "history", "keepHistory", "candidates"].includes(method) &&
          projectDir === task.workDir &&
          taskId === this.taskId) ||
        (["input", "resize", "close", "replay", "stopService"].includes(method) &&
          this.terminal(terminalId))
      )
        return dispatch(call);
    }
    if (service === "speech") return this.voice.call(call, dispatch, this.taskId);
    if (service === "tools" && ["list", "readFile"].includes(method)) return dispatch(call);
    if (service === "secrets" && taskId === this.taskId && ["submit", "decline"].includes(method))
      return dispatch(call);
    if (service === "shell") {
      if (
        ["microphone", "openMicrophoneSettings"].includes(method) ||
        (taskId === this.taskId &&
          [
            "previewPending",
            "previewAnswer",
            "devicePending",
            "deviceAnswer",
            "deviceSessions",
          ].includes(method))
      )
        return dispatch(call);
      if (
        method === "deviceAgent" &&
        taskId === this.taskId &&
        (input as { allow: boolean }).allow === false
      )
        return dispatch(call);
      if (method === "previewAct") {
        const { action, previewId } = input as { action: string; previewId: string };
        if (!["take", "continue"].includes(action)) return denied();
        const current = (await dispatch({
          service,
          method: "previewPending",
          input: { taskId: this.taskId },
        })) as { page?: { previewId: string } };
        if (current.page && current.page.previewId === previewId) return dispatch(call);
      }
    }
    if (service === "connect") {
      if (["showApp", "appAction", "appLive"].includes(method) && taskId === this.taskId)
        return dispatch(call);
      const ctx = ["change", "expand"].includes(method)
        ? (input as { context: ConnectContext }).context
        : (input as ConnectContext);
      if (
        ["skills", "status", "expand", "change"].includes(method) &&
        ctx?.taskId === this.taskId &&
        ctx.projectDir === task.projectDir
      )
        return dispatch(call);
    }
    if (service === "issues") {
      if (["links", "unlink"].includes(method) && taskId === this.taskId) return dispatch(call);
      const { ref, scope } = input as IssueLink & { scope: IssueScope };
      if (method === "detail") {
        const links = (await dispatch({
          service,
          method: "links",
          input: { taskId: this.taskId },
        })) as IssueLink[];
        if (links.some((item) => issueId(item.ref) === issueId(ref))) return dispatch(call);
      }
      if (
        method === "status" ||
        method === "resolve" ||
        (method === "link" && taskId === this.taskId)
      ) {
        const status = (await dispatch({ service, method: "status", input: {} })) as IssueStatus;
        const bindings = status.bindings.filter((b) => b.projectDir === task.projectDir);
        const bound = (s: IssueScope) =>
          bindings.some(
            (b) =>
              b.tracker === s.tracker &&
              b.host === s.host &&
              b.account === s.account &&
              b.scopes.includes(s.scope),
          );
        if (method === "status") {
          const connections = status.connections
            .map((c) => ({ ...c, scopes: c.scopes.filter((s) => bound({ ...c, scope: s.id })) }))
            .filter((c) => c.scopes.length);
          return { ...status, connections, bindings, views: [], pending: [] };
        }
        if (bound(method === "resolve" ? scope : ref)) return dispatch(call);
      }
    }
    if (service === "forge" && method === "links") {
      const list = (await dispatch(call)) as { links: { taskId: string }[] };
      return { links: list.links.filter((l) => l.taskId === this.taskId) };
    }
    if (
      (service === "settings" && method === "get") ||
      (service === "setup" && method === "policy") ||
      (service === "appearance" && method === "get") ||
      (service === "git" &&
        workDir === task.workDir &&
        ["status", "changes", "branches"].includes(method)) ||
      (service === "files" && projectDir === task.workDir) ||
      (service === "shell" &&
        (["info", "openUrl", "pasteText", "pickFiles"].includes(method) ||
          (method === "openFile" && projectDir === task.workDir)))
    )
      return dispatch(call);
    return denied();
  }
}
