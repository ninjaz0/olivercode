import { randomUUID } from "node:crypto";
import { type AgentEvent, type AgentFactory, availableCommand } from "@olivercode/agents";
import {
  type EngineCommand as Command,
  Entry,
  Project,
  type QueuedMessage,
  type Receipt,
  type SnapshotProgress,
  type Step,
  Task,
  type TaskState,
  Turn,
} from "@olivercode/contracts";
import {
  type Copies,
  cancelQueuedCopy,
  copyProject,
  folderMissing,
  projectStatus,
  saveCopyProject,
  trackSettlement,
} from "./copies.ts";
import { releaseAnswer } from "./drafts.ts";
import { finishGoal, pauseGoal } from "./goals.ts";
import { OutputTails } from "./output.ts";
import { pathKey } from "./paths.ts";
import { readyPlan } from "./plans.ts";
import { wake } from "./reminders.ts";
import { type SeedHooks, SeedStorage } from "./seeds.ts";
import type { Outcome } from "./signals.ts";
import { active, transition } from "./state.ts";
import { storedTool } from "./steps.ts";
import type { Status, Store, TurnRecord } from "./store.ts";
import { observeTokens, observeUsage } from "./usage.ts";

export function requireValue<T>(value: T | null | undefined, code = "not_found"): T {
  if (value === undefined || value === null) throw new Error(code);
  return value;
}
export function entryBase(task: Task) {
  return { taskId: task.taskId, turnId: task.turnId, entryId: randomUUID(), at: Date.now() };
}
export type InputCommand = Extract<Command, { type: "approve" | "answer" }>;
export function outstanding(entries: Entry[]) {
  return entries.filter(
    (e) =>
      (e.kind === "approval" && e.approval.status === "pending") ||
      (e.kind === "question" && e.question.status === "pending"),
  );
}
export function answerEntry(source: Entry[], input: InputCommand): Entry {
  for (const entry of outstanding(source)) {
    if (
      input.type === "approve" &&
      entry.kind === "approval" &&
      entry.approval.requestId === input.requestId
    ) {
      if (!entry.approval.options.some((o) => o.optionId === input.optionId))
        throw new Error("unknown_option");
      return {
        ...entry,
        approval: { ...entry.approval, status: "answered", selected: input.optionId },
      };
    }
    if (
      input.type === "answer" &&
      entry.kind === "question" &&
      entry.question.requestId === input.requestId
    ) {
      for (const a of input.attachments ?? []) {
        if (
          !input.answer ||
          !(a.type === "image" ? entry.question.accepts?.images : entry.question.accepts?.files)
        )
          throw new Error(a.type === "image" ? "unsupported_image" : "unsupported_file");
      }
      return {
        ...entry,
        question: {
          ...entry.question,
          status: "answered",
          answer: input.answer ?? undefined,
          attachments: input.attachments,
        },
      };
    }
  }
  throw new Error("stale_request");
}
function cancelEntry(entry: Entry, id?: string): Entry | undefined {
  if (
    !id &&
    entry.kind === "tool" &&
    (entry.status === "pending" || entry.status === "in_progress")
  )
    return { ...entry, status: "cancelled", endedAt: Date.now() };
  if (
    entry.kind === "approval" &&
    entry.approval.status === "pending" &&
    (!id || entry.approval.requestId === id)
  )
    return { ...entry, approval: { ...entry.approval, status: "cancelled" } };
  if (
    entry.kind === "question" &&
    entry.question.status === "pending" &&
    (!id || entry.question.requestId === id)
  )
    return { ...entry, question: { ...entry.question, status: "cancelled" } };
}

// ACP sends a full plan without stable step IDs. Prefer the same position.
// A move is only unambiguous when both versions have exactly one such step.
function uniqueSteps(steps: Step[]) {
  const byContent = new Map<string, Step | undefined>();
  for (const step of steps)
    byContent.set(step.content, byContent.has(step.content) ? undefined : step);
  return byContent;
}
function timeSteps(previous: Step[], incoming: Step[], at: number) {
  const before = uniqueSteps(previous);
  const after = uniqueSteps(incoming);
  return incoming.map(({ content, status, priority }, i) => {
    const old =
      previous[i]?.content === content ? previous[i] : after.get(content) && before.get(content);
    const step: Step = { content, status, priority };
    // A completed item reopened by the agent starts another attempt.
    if (old?.startedAt !== undefined && (old.status !== "completed" || status === "completed"))
      step.startedAt = old.startedAt;
    else if (status === "in_progress") step.startedAt = at;
    if (status === "completed") step.endedAt = old?.endedAt ?? at;
    return step;
  });
}

export function summarize(row: TurnRecord) {
  if (!row.changes) return row.summary;
  const done = new Set(row.turn.undonePaths);
  const kept = row.turn.undone ? [] : row.changes.filter((c) => !done.has(c.path));
  return {
    files: kept.length,
    additions: kept.reduce((n, c) => n + (c.additions ?? 0), 0),
    deletions: kept.reduce((n, c) => n + (c.deletions ?? 0), 0),
  };
}
export class Ledger {
  readonly output = new OutputTails();
  notifyParent?: (task: Task, entry?: Entry) => void;
  readonly db: Store;
  readonly seeds: SeedStorage;
  readonly handoffChars?: () => number | undefined;
  constructor(db: Store, hooks: SeedHooks & { handoffChars?: () => number | undefined } = {}) {
    this.handoffChars = hooks.handoffChars;
    this.db = db;
    this.seeds = new SeedStorage(db, hooks);
  }
  task(id: string) {
    return requireValue(this.db.get("tasks", id));
  }
  turn(taskId: string, id: string) {
    const row = requireValue(this.db.get("turns", id));
    if (row.turn.taskId !== taskId) throw new Error("not_found");
    return row;
  }
  project(projectDir: string): Project {
    // Parsing fills in fields that records from older versions do not have.
    return Project.parse(
      copyProject(this.db, projectDir) ??
        this.db.get("projects", pathKey(projectDir)) ?? {
          projectDir,
          trusted: false,
          recoveryPending: false,
        },
    );
  }
  folder(root: string, missing: boolean) {
    const project = this.project(root);
    if (project.missing === missing) return;
    this.db.transaction(() => this.saveProject({ ...project, missing }));
  }
  saveProject(project: Project) {
    if (saveCopyProject(this.db, project)) return;
    const key = pathKey(project.projectDir);
    const previous = this.db.get("projects", key);
    if (previous && previous.missing !== project.missing)
      for (const task of this.db.all("tasks"))
        if (pathKey(task.projectDir) === key)
          this.saveTask({ ...task, folderMissing: folderMissing(task, project.missing) });
    this.db.put("projects", key, project);
    this.db.publish({ type: "project", ...projectStatus(this.db, project) });
  }
  saveAgent(agent: Status) {
    this.db.put("agents", agent.status.agentId, agent);
    this.db.publish({ type: "agent", ...agent });
  }
  saveTask(task: Task, updatedAt = Date.now()) {
    trackSettlement(this.db, task);
    const old = this.db.get("tasks", task.taskId);
    if (old) {
      const changed =
        old.box !== task.box ||
        old.groupId !== task.groupId ||
        old.wakeAt !== task.wakeAt ||
        old.wakeOnQuota !== task.wakeOnQuota ||
        old.pinned !== task.pinned ||
        old.title !== task.title ||
        old.unread !== task.unread;
      task.sidebarRevision = Math.max(
        task.sidebarRevision ?? 0,
        (old.sidebarRevision ?? 0) + Number(changed),
      );
      if (task.pinned) task.pinnedAt ??= old.pinnedAt ?? old.updatedAt;
    }
    task.updatedAt = updatedAt;
    this.db.put("tasks", task.taskId, Task.parse(task));
    this.db.publish({ type: "task", task });
  }
  saveTurn(row: TurnRecord) {
    Turn.parse(row.turn);
    this.db.put("turns", row.turn.turnId, row, row.turn.taskId);
    this.db.publish({ type: "turn", turn: row.turn });
  }
  saveEntry(entry: Entry) {
    if (entry.kind === "tool") entry = storedTool(entry);
    if (entry.kind === "question" && entry.question.status !== "pending")
      releaseAnswer(this.db, entry.taskId, entry.entryId);
    if (entry.kind === "message" && entry.role === "steering") this.db.helpers.reset(entry.taskId);
    this.db.put("entries", entry.entryId, Entry.parse(entry), entry.taskId);
    this.db.publish({ type: "entry", entry });
    if (
      (entry.kind === "approval" && entry.approval.status === "pending") ||
      (entry.kind === "question" && entry.question.status === "pending")
    )
      this.notifyParent?.(this.task(entry.taskId), entry);
  }
  receipt(command: Command, status: Receipt["status"], details: Partial<Receipt> = {}): Receipt {
    const taskId =
      "newTaskId" in command && command.newTaskId
        ? command.newTaskId
        : "taskId" in command
          ? command.taskId
          : undefined;
    const receipt: Receipt = {
      type: "receipt",
      commandId: command.commandId,
      status,
      ...(taskId === undefined ? {} : { taskId }),
      ...details,
    };
    this.db.put("commands", command.commandId, { command, receipt }, receipt.taskId);
    this.db.publish({ type: "receipt", receipt });
    return receipt;
  }
  move(task: Task, row: TurnRecord, to: TaskState) {
    task.state = transition(task.state, to);
    if (to === "login_required" || to === "failed") wake(task, to);
    row.turn.state = task.state;
    this.saveTask(task);
    this.saveTurn(row);
  }
  refreshWaiting(task: Task) {
    const first = outstanding(this.db.all("entries", task.taskId))[0];
    const state =
      first?.kind === "approval"
        ? "awaiting_approval"
        : first || task.secret
          ? "awaiting_answer"
          : "running";
    task.pending =
      first?.kind === "approval"
        ? first.approval.title
        : first?.kind === "question"
          ? first.question.message
          : undefined;
    task.pendingUnclear =
      first?.kind === "approval" && first.approval.detailsMissing
        ? first.approval.toolKind === "execute"
          ? "command"
          : "action"
        : undefined;
    const row = this.turn(task.taskId, task.turnId);
    const request = first?.entryId ?? task.secret?.requestId;
    if (!task.sideOf && request && request !== row.plan.snoozedEntryId) {
      task.unread = true;
      if (state !== "running") wake(task, state);
    }
    if (task.state !== state) this.move(task, row, state);
    else this.saveTask(task);
  }
  queue(taskId: string) {
    return this.db.get("queues", taskId) ?? [];
  }
  saveQueue(taskId: string, messages: QueuedMessage[]) {
    this.db.put("queues", taskId, messages, taskId);
    this.db.publish({ type: "queue", taskId, messages });
  }
  pause(taskId: string) {
    const list = this.queue(taskId);
    if (list.some((m) => !m.paused))
      this.saveQueue(
        taskId,
        list.map((m) => ({ ...m, paused: true })),
      );
  }
  agentEnded(taskId: string, turnId: string, at: number, recording: boolean) {
    this.db.transaction(() => {
      const task = this.task(taskId);
      if (task.turnId !== turnId || !active(task.state)) return;
      const row = this.turn(taskId, turnId);
      // Existing list and conversation clocks both read endedAt.
      row.turn.agentEndedAt = at;
      row.turn.endedAt = at;
      task.endedAt = at;
      if (recording) task.recording = true;
      this.saveTurn(row);
      this.saveTask(task);
    });
  }
  finish(
    task: Task,
    to: TaskState,
    reason: string,
    resetsAt?: string,
    advance = false,
    outcome?: Outcome,
  ) {
    task.secret = undefined;
    task.commandPromptReady = undefined;
    task.waitingForCommand = undefined;
    if (to !== "completed") this.clearCommands(task, task.turnId);
    if (task.nativeHelpers)
      task.nativeHelpers = task.nativeHelpers.map((h) =>
        h.state === "running" ? { ...h, state: to === "stopped" ? "stopped" : "unknown" } : h,
      );
    cancelQueuedCopy(this.db, task);
    const row = this.turn(task.taskId, task.turnId);
    const entries = this.db.all("entries", task.taskId);
    if (to === "completed" && outstanding(entries).length) {
      to = "failed";
      reason = "unanswered_request";
    }
    if (to === "completed" && row.turn.mode === "plan") {
      if (!row.summary?.files) task.planReady = readyPlan(this, task, entries);
      if (!task.planReady) {
        to = "failed";
        reason = row.summary?.files ? "plan_changed_files" : "empty_plan";
      }
    }
    if (to !== "completed" && !(advance && to === "stopped")) this.pause(task.taskId);
    for (const e of entries) {
      if (
        e.kind === "tool" &&
        e.backgroundCommand &&
        task.backgroundCommands?.some((s) => s.turnId === e.turnId && s.toolCallId === e.toolCallId)
      )
        continue;
      const cancelled = cancelEntry(e);
      if (cancelled?.kind === "tool" && row.turn.agentEndedAt !== undefined)
        cancelled.endedAt = row.turn.agentEndedAt;
      if (cancelled) this.saveEntry(cancelled);
    }
    const thisTurn = entries.filter((e) => e.turnId === task.turnId);
    if (
      task.goal &&
      thisTurn.some(
        (e) =>
          (e.kind === "approval" &&
            (!e.approval.selected ||
              e.approval.options.some(
                (o) => o.optionId === e.approval.selected && o.kind.startsWith("reject"),
              ))) ||
          (e.kind === "question" && !e.question.answer),
      )
    )
      pauseGoal(task);
    finishGoal(this, task, row, to, !!outcome?.met);
    if (
      to === "completed" &&
      row.plan.report === "if_needed" &&
      !task.planReady &&
      (outcome?.quiet ||
        (outcome?.empty && !thisTurn.some((e) => e.kind === "plan" && e.markdown && !e.removed)))
    ) {
      task.nothingToReport = true;
      row.turn.nothingToReport = true;
    }
    if (task.nothingToReport && task.scheduleId) {
      // The previous unread result still needs a visible home. A user can
      // also explicitly mark it read while this quiet turn is in progress.
      if (
        !task.unread &&
        !task.pinned &&
        !task.neverSettle &&
        !task.goal &&
        task.box === "active" &&
        !this.queue(task.taskId).length
      ) {
        task.box = "settled";
        task.settledAt = Date.now();
      }
    } else task.unread = !task.sideOf && !task.nothingToReport && task.goal?.state !== "active";
    task.reason = reason;
    task.resetsAt = resetsAt;
    task.endedAt = row.turn.agentEndedAt ?? Date.now();
    task.recording = undefined;
    task.pending = undefined;
    task.pendingUnclear = undefined;
    task.backingUp = undefined;
    task.waitingFor = undefined;
    Object.assign(row.turn, { endedAt: task.endedAt, reason, resetsAt });
    if (row.plan.compact && to === "completed")
      this.saveEntry({ ...entryBase(task), kind: "divider", divider: "context_compacted" });
    this.db.usage.finish(task, row, to);
    this.move(task, row, to);
    this.notifyParent?.(task);
    const intent = requireValue(this.db.get("commands", requireValue(row.plan.commandId)));
    this.receipt(
      intent.command,
      to === "interrupted" ? "interrupted" : to === "failed" ? "failed" : "done",
      to === "failed" ? { error: reason } : {},
    );
  }
  // Before native mode switches belonged to the engine, a task could save
  // them as ordinary settings. Never carry those into a new session.
  cleanModes(agents: ReadonlyMap<string, AgentFactory>) {
    for (const task of this.db.all("tasks")) {
      // Older versions consumed the plan but kept its card waiting on the source.
      if (task.planReady && this.db.get("turns", task.turnId)?.plan.acceptedAs) {
        task.planReady = undefined;
        task.unread = false;
        this.saveTask(task, task.updatedAt);
      }
      const keys = agents.get(task.agentId)?.modes?.keys;
      const commands = task.commands.filter(availableCommand);
      const options = task.configOptions.filter((o) => !keys?.has(o.id));
      const settings = Object.entries(task.settings).filter(([id]) => !keys?.has(id));
      if (
        commands.length !== task.commands.length ||
        options.length !== task.configOptions.length ||
        settings.length !== Object.keys(task.settings).length
      )
        this.saveTask(
          { ...task, commands, configOptions: options, settings: Object.fromEntries(settings) },
          task.updatedAt,
        );
    }
    for (const agent of this.db.all("agents")) {
      const keys = agents.get(agent.status.agentId)?.modes?.keys;
      if (!keys) continue;
      if (!agent.status.configOptions) continue;
      const options = agent.status.configOptions.filter((o) => !keys.has(o.id));
      if (options.length !== agent.status.configOptions.length)
        this.saveAgent({ ...agent, status: { ...agent.status, configOptions: options } });
    }
  }
  // Commands belong to one live adapter only. Never replay a PID or
  // resurrect a service from a previous engine process.
  clearCommands(task: Task, turnId?: string) {
    const targets = task.backgroundCommands?.filter((c) => !turnId || c.turnId === turnId);
    if (!targets?.length) return;
    for (const e of this.db.all("entries", task.taskId)) {
      if (
        e.kind === "tool" &&
        e.backgroundCommand &&
        targets.some((c) => c.turnId === e.turnId && c.toolCallId === e.toolCallId)
      )
        this.saveEntry({
          ...e,
          status: "cancelled",
          endedAt: Date.now(),
          backgroundCommand: { ...e.backgroundCommand, state: "stopped", canStop: false },
        });
    }
    const remaining = task.backgroundCommands?.filter((c) => !targets.includes(c));
    task.backgroundCommands = remaining?.length ? remaining : undefined;
    this.saveTask(task, task.updatedAt);
  }
  interrupt() {
    this.db.transaction(() => {
      for (const task of this.db.all("tasks")) {
        this.pause(task.taskId);
        this.clearCommands(task);
      }
      for (const task of this.db.all("tasks"))
        if (active(task.state) || task.state === "queued")
          this.finish(task, "interrupted", "interrupted");
        else if (task.goal?.state === "active") {
          pauseGoal(task);
          this.saveTask(task);
        }
      for (const intent of this.db.all("commands"))
        if (intent.receipt.status === "accepted") this.receipt(intent.command, "interrupted");
    });
  }
  private readonly copyProgress = new Map<string, SnapshotProgress>();
  async prepareCopy(copies: Copies, task: Task, signal?: AbortSignal) {
    const { taskId, turnId } = task;
    if (task.workspace?.kind !== "copy" || task.workspace.state !== "preparing")
      return copies.prepare(taskId, signal);
    const report = this.progress(taskId, turnId);
    const step: SnapshotProgress = {
      phase: "before",
      copying: true,
      files: 0,
      bytes: 0,
      cached: 0,
      done: false,
    };
    this.copyProgress.set(turnId, step);
    try {
      report(step);
      return await copies.prepare(taskId, signal);
    } finally {
      this.copyProgress.delete(turnId);
      report({ ...step, done: true });
    }
  }
  progress(taskId: string, turnId: string) {
    return (progress: SnapshotProgress) => {
      const copy = this.copyProgress.get(turnId);
      if (copy && !progress.copying) {
        // The copier finishes transferring bytes before the baseline is stored.
        // Keep the final counts visible while the workspace is still preparing.
        copy.files = progress.files;
        copy.bytes = progress.bytes;
        progress = { ...copy };
      }
      this.db.transaction(() =>
        this.db.publish({ type: "snapshot_progress", taskId, turnId, progress }),
      );
    };
  }
  agentEvent(
    taskId: string,
    turnId: string,
    event: AgentEvent,
    registered: boolean | "service" = true,
  ) {
    const task = this.task(taskId);
    if (registered === "service") {
      if (
        event.type !== "output" &&
        !(event.type === "tool" && event.backgroundCommand) &&
        event.type !== "background_resume"
      )
        return;
    } else if (!active(task.state) || task.turnId !== turnId) return;
    if (event.type === "output")
      return this.output.push(taskId, turnId, event.toolCallId, event.text, event.append);
    const base = entryBase(task);
    this.db.transaction(() => {
      switch (event.type) {
        case "background_resume":
          task.backgroundResume = true;
          task.unread = true;
          this.saveTask(task);
          break;
        case "command_wait":
          task.commandPromptReady = event.promptReady || undefined;
          task.waitingForCommand = event.waiting || undefined;
          this.saveTask(task);
          break;
        case "child_updated": {
          const child = event.child;
          if (child.sessionId !== task.sessionId) break;
          const list = task.nativeHelpers ?? [];
          const index = list.findIndex(
            (h) => h.sessionId === child.sessionId && h.childId === child.childId,
          );
          if (index >= 0) list[index] = child;
          else if (list.length < 32) list.push(child);
          task.nativeHelpers = list;
          this.saveTask(task);
          break;
        }
        case "message":
          this.saveEntry({
            ...base,
            kind: "message",
            role: event.role,
            text: event.text,
            messageId: event.messageId,
            ...(event.background ? { background: true } : {}),
          });
          break;
        case "file":
          this.saveEntry({ ...base, kind: "file", path: event.path });
          break;
        case "cursor": {
          const previous = this.db
            .all("entries", taskId)
            .find(
              (e) =>
                e.turnId === turnId &&
                e.kind === "cursor" &&
                e.cursor.cursorId === event.cursor.cursorId,
            );
          this.saveEntry({ ...(previous ?? base), kind: "cursor", cursor: event.cursor });
          break;
        }
        case "tool": {
          const previous = this.db
            .all("entries", taskId)
            .find(
              (e) => e.turnId === turnId && e.kind === "tool" && e.toolCallId === event.toolCallId,
            );
          const tool = previous?.kind === "tool" ? previous : undefined;
          if (event.backgroundCommand) {
            const commands = (task.backgroundCommands ?? []).filter(
              (c) => c.turnId !== turnId || c.toolCallId !== event.toolCallId,
            );
            const { state } = event.backgroundCommand;
            if (state === "running" || state === "paused")
              commands.push({
                turnId,
                toolCallId: event.toolCallId,
                title: (event.command || tool?.command || event.title || "后台命令")
                  .slice(0, 2048)
                  .toWellFormed(),
                ...event.backgroundCommand,
              });
            task.backgroundCommands = commands.length ? commands : undefined;
            this.saveTask(task, task.updatedAt);
          }
          // The launcher may finish before the async shell is announced.
          if (tool?.endedAt && !event.backgroundCommand) break;
          const status =
            event.backgroundCommand?.state === "stopped"
              ? "cancelled"
              : (event.status ?? tool?.status ?? "pending");
          this.saveEntry({
            ...(tool ?? base),
            turnId,
            ...event,
            startedAt: tool?.startedAt ?? base.at,
            endedAt:
              status === "completed" || status === "failed" || status === "cancelled"
                ? base.at
                : undefined,
            kind: "tool",
            title: event.title ?? tool?.title ?? "",
            toolCallId: event.toolCallId,
            status,
          });
          break;
        }
        case "commands": {
          task.commands = event.commands.filter(availableCommand);
          this.saveTask(task);
          const agent = registered ? this.db.get("agents", task.agentId) : undefined;
          if (agent) {
            agent.status.capabilities.compact = task.commands.some((c) => c.name === "compact");
            this.saveAgent(agent);
          }
          break;
        }
        case "config": {
          task.configOptions = event.configOptions;
          this.saveTask(task);
          const agent = registered ? this.db.get("agents", task.agentId) : undefined;
          if (agent) {
            agent.status.configOptions = event.configOptions;
            this.saveAgent(agent);
          }
          break;
        }
        case "plan_exit": {
          const row = this.turn(taskId, turnId);
          if (row.turn.mode === "plan" && event.markdown?.trim())
            readyPlan(this, task, this.db.all("entries", taskId), event.markdown);
          break;
        }
        case "tokens":
          observeTokens(this.db, task, event);
          break;
        case "plan":
        case "usage": {
          const row = this.turn(taskId, turnId);
          const old = this.db
            .all("entries", taskId)
            .find(
              (e) =>
                e.turnId === turnId &&
                (event.type === "usage"
                  ? e.kind === "usage"
                  : e.kind === "plan" && event.planId === e.planId),
            );
          if (event.type === "plan") {
            const previous = old?.kind === "plan" ? old.steps : [];
            const steps = event.removed ? [] : timeSteps(previous, event.steps, base.at);
            row.turn.steps = steps;
            const next =
              steps.find((s) => s.status === "in_progress") ??
              steps.find((s) => s.status === "pending") ??
              steps.at(-1);
            task.progress = next
              ? { current: steps.indexOf(next) + 1, total: steps.length, label: next.content }
              : undefined;
            this.saveTask(task);
            this.saveEntry({
              ...base,
              entryId: old?.entryId ?? base.entryId,
              at: old?.at ?? base.at,
              kind: "plan",
              ...event,
              steps,
            });
          } else {
            observeUsage(row, event.usage);
            row.turn.usage = event.usage;
            this.saveEntry({ ...(old ?? base), kind: "usage", usage: event.usage });
          }
          this.saveTurn(row);
          break;
        }
        case "approval":
          this.saveEntry({ ...base, kind: "approval", approval: event.approval });
          if (event.approval.status === "pending") this.refreshWaiting(task);
          break;
        case "question":
          this.saveEntry({ ...base, kind: "question", question: event.question });
          this.refreshWaiting(task);
          break;
        case "cancel_request": {
          for (const entry of this.db.all("entries", taskId)) {
            const cancelled = cancelEntry(entry, event.requestId);
            if (cancelled) this.saveEntry(cancelled);
          }
          this.refreshWaiting(task);
          break;
        }
        case "quota":
        case "login": {
          const agent = registered ? this.db.get("agents", task.agentId) : undefined;
          if (event.type === "quota") {
            task.quota = event.quota;
            this.saveTask(task);
            if (agent) agent.quota = event.quota;
          } else if (agent) agent.status.login = event.login;
          if (agent) this.saveAgent(agent);
          break;
        }
        case "end":
          break; // Completion is published after process cleanup and the final snapshot.
      }
    });
  }
}
