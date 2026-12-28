import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type Agent,
  AgentError,
  type AgentFactory,
  type AgentMode,
  type AgentSink,
  initialStatus,
} from "@olivercode/agents";
import type { Approval, Command, Cursor, Entry, Task, TaskState } from "@olivercode/contracts";
import { canonical, type Seed, type Snapshots } from "@olivercode/snapshots";
import type { Backups } from "./backups.ts";
import { type Copies, CopyError } from "./copies.ts";
import type { Delegates } from "./delegates.ts";
import { portable } from "./handoff.ts";
import { type Ledger, requireValue, summarize } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import { safeEdit } from "./permission.ts";
import { restrictedApproval } from "./plans.ts";
import { protectedPath } from "./protected-paths.ts";
import { exhausted } from "./reminders.ts";
import { Signals, withoutMarkers } from "./signals.ts";
import { active } from "./state.ts";
import { limitedNotice } from "./store.ts";

interface Job {
  mode: AgentMode;
  taskId: string;
  turnId: string;
  workDir: string;
  agent?: Agent;
  controller: AbortController;
  abort?: "stopped" | "interrupted";
  done?: Promise<void>;
  settling?: boolean;
  steering?: boolean;
  advance?: boolean;
  modeVersion?: number;
  helper?: boolean;
  limitedNotice?: boolean;
  bound?: boolean;
}
interface Connection {
  suggestions?: boolean;
  factory: AgentFactory;
  loginRevision?: symbol;
  agent: Agent;
  workDir: string;
  agentId: string;
  sessionId?: string;
  route: { emit?: AgentSink };
  timer?: NodeJS.Timeout;
}
type Service = { taskId: string; turnId: string; connection: Connection; closing?: Promise<void> };
type ProjectAction = Extract<Command, { type: "inspect" | "login" | "logout" | "refresh_quota" }>;
export interface Runtime {
  allowedAgent?: (root: string, agentId: string) => boolean;
  suggestions: import("./suggestions.ts").Suggestions;
  setupCopy?: (task: Task, planId: string, signal: AbortSignal) => Promise<void>;
  copies: Copies;
  initialBackup: Backups;
  resolveSeed?: (id: string, signal: AbortSignal) => Promise<Seed>;
  agents: ReadonlyMap<string, AgentFactory>;
  snapshots: (root: string) => Promise<Snapshots>;
  deliver: (taskId: string, step?: boolean) => void;
  completed: (taskId: string, turnId: string) => void;
  quota: (agentId: string, quota: Task["quota"]) => void;
  limit: number;
  sharedLimit?: boolean;
  data: string;
  probeLimit: number;
  idleTimeoutMs: number;
}
export function reasonOf(error: unknown) {
  return error instanceof AgentError || error instanceof CopyError
    ? error.message
    : "operation_failed";
}
export class Scheduler {
  delegates?: Delegates;
  private readonly jobs = new Map<string, Job>();
  private readonly locked = new Set<string>();
  private readonly ledger: Ledger;
  private readonly runtime: Runtime;
  private closing = false;
  private inspecting = 0;
  private readonly checks = new Map<
    string,
    {
      agent: Agent;
      agentId: string;
      kind: "quota" | "inspect";
      controller: AbortController;
    }
  >();
  private readonly waiting = new Set<() => void>();
  private readonly shutdown = new AbortController();
  private readonly idle = new Map<string, Connection>();
  private readonly disposing = new Set<Promise<void>>();
  // The adapter still owns the service. A subsequent turn has a separate
  // route and a fresh tool lease, even if it resumes the same session.
  private readonly services = new Map<string, Service>();
  commandAgent(taskId: string, turnId: string) {
    const service = this.services.get(turnId);
    if (service?.taskId === taskId && !service.closing) return service.connection.agent;
    const job = this.jobs.get(taskId);
    if (job?.turnId === turnId && !job.abort && !job.settling) return job.agent;
  }
  private async closeService(s: Service) {
    const { connection, taskId, turnId } = s;
    clearTimeout(connection.timer);
    connection.route.emit = undefined;
    await connection.agent.close();
    this.services.delete(turnId);
    const task = this.db.get("tasks", taskId);
    if (task) this.db.transaction(() => this.ledger.clearCommands(task, turnId));
  }
  async stopServices(matches: (service: Service) => boolean) {
    await Promise.all(
      [...this.services.values()].filter(matches).map((s) => (s.closing ??= this.closeService(s))),
    );
  }
  private keepService(job: Job, connection: Connection) {
    const { taskId, turnId } = job;
    const record: Service = { taskId, turnId, connection };
    this.services.set(turnId, record);
    const stop = () => {
      void this.stopServices((s) => s === record).catch(() => {});
    };
    connection.route.emit = (event) => {
      if (event.type === "background_closed") return stop();
      if (
        event.type === "login" &&
        (event.login === "unauthenticated" ||
          (connection.sessionId && connection.agent.checkSession?.(connection.sessionId)))
      )
        return stop();
      if (event.type === "background_resume") {
        this.ledger.agentEvent(taskId, turnId, event, "service");
        if (!this.ledger.task(taskId).backgroundCommands?.some((c) => c.turnId === turnId)) stop();
        return;
      }
      // A parked adapter may update only its own shell entries, never ask
      // for approval or append assistant text to a later conversation.
      if (event.type !== "output" && !(event.type === "tool" && event.backgroundCommand)) return;
      this.ledger.agentEvent(taskId, turnId, event, "service");
      if (
        event.type === "tool" &&
        !this.ledger.task(taskId).backgroundCommands?.some((c) => c.turnId === turnId)
      ) {
        // Keep a short drain window for terminal deltas and a late turn.
        connection.timer ??= setTimeout(stop, 5000);
        connection.timer.unref();
      }
    };
  }
  private readonly loginRevisions = new Map<string, symbol>();
  private current(connection: Connection) {
    return (
      this.agents.get(connection.agentId) === connection.factory &&
      this.loginRevisions.get(connection.agentId) === connection.loginRevision
    );
  }
  private refreshConnections(agentId: string) {
    // External sign-in can replace the account without changing the public
    // login state. Let active turns finish, then resume on a new process.
    this.loginRevisions.set(agentId, Symbol());
    for (const job of this.jobs.values()) {
      if (job.bound && this.ledger.task(job.taskId).agentId === agentId)
        this.delegates?.revoke(job.taskId);
    }
    return Promise.all(
      [...this.idle].filter(([, item]) => item.agentId === agentId).map(([id]) => this.discard(id)),
    );
  }
  discard(taskId: string) {
    const entry = this.idle.get(taskId);
    if (!entry) return;
    this.idle.delete(taskId);
    clearTimeout(entry.timer);
    const closing = entry.agent.close();
    this.disposing.add(closing);
    const finish = () => this.disposing.delete(closing);
    closing.then(finish, finish);
    return closing;
  }
  async discardProject(root: string) {
    await Promise.all(
      [...this.idle].filter(([, v]) => overlaps(root, v.workDir)).map(([key]) => this.discard(key)),
    );
  }
  private async connect(job: Job, task: Task, root: string, emit: AgentSink) {
    const saved = this.idle.get(task.taskId);
    const plan = this.ledger.turn(task.taskId, task.turnId).plan;
    const factory = this.factory(task.agentId);
    const suggestions = this.runtime.suggestions.start(
      task,
      !!plan.suggest,
      !!factory.nativeSuggestions,
    );
    if (
      !suggestions &&
      !saved?.suggestions &&
      job.mode === "do" &&
      saved?.sessionId &&
      this.current(saved) &&
      saved.sessionId === plan.sessionId &&
      !plan.cursor &&
      pathKey(saved.workDir) === pathKey(root) &&
      saved.agentId === task.agentId
    ) {
      this.idle.delete(task.taskId);
      clearTimeout(saved.timer);
      saved.route.emit = emit;
      return saved;
    }
    if (job.mode !== "readOnly") await this.discardProject(root);
    if (job.abort) return;
    const route = { emit };
    const connection: Connection = {
      suggestions,
      factory,
      loginRevision: this.loginRevisions.get(task.agentId),
      agentId: task.agentId,
      workDir: root,
      route,
      agent: factory(
        root,
        (e, buffered) => {
          if (e.type === "suggestion") {
            if (suggestions && !job.abort)
              this.runtime.suggestions.receive(task.taskId, task.turnId, e.text);
            return;
          }
          route.emit?.(e, buffered);
        },
        { suggestions },
      ),
    };
    return connection;
  }
  private park(taskId: string, connection: Connection) {
    connection.route.emit = undefined;
    connection.timer = setTimeout(
      () => this.discard(taskId),
      connection.suggestions ? 2000 : this.runtime.idleTimeoutMs,
    );
    connection.timer.unref();
    this.idle.set(taskId, connection);
    const oldest = this.idle.keys().next().value;
    if (oldest && this.idle.size > this.runtime.limit) this.discard(oldest);
  }
  constructor(ledger: Ledger, runtime: Runtime) {
    this.ledger = ledger;
    this.runtime = runtime;
  }
  private get db() {
    return this.ledger.db;
  }
  private occupied(root: string) {
    return (
      [...this.jobs.values()].some((j) => j.mode !== "readOnly" && overlaps(j.workDir, root)) ||
      [...this.locked].some((p) => overlaps(p, root))
    );
  }
  private get reading() {
    return [...this.jobs.values()].filter((j) => j.mode === "readOnly").length;
  }
  private get full() {
    return this.jobs.size - this.reading + this.locked.size >= this.runtime.limit;
  }
  private blocked(root: string) {
    return (
      this.runtime.copies.blocked(root) ||
      this.db.all("projects").some((p) => p.recoveryPending && overlaps(p.projectDir, root))
    );
  }
  reserved(root: string) {
    return [...this.locked].some((p) => overlaps(p, root));
  }
  reserve(root: string, recovery = false, other?: string) {
    const roots = other ? [root, other] : [root];
    if (
      this.closing ||
      roots.some((path) => this.occupied(path) || (!recovery && this.blocked(path))) ||
      this.full
    )
      throw new Error("project_busy");
    for (const path of roots) this.locked.add(path);
    return () => {
      for (const path of roots) this.locked.delete(path);
      this.schedule();
    };
  }
  get agents() {
    return this.runtime.agents;
  }
  replaceAgents(agents: ReadonlyMap<string, AgentFactory>) {
    const previous = this.agents;
    this.db.transaction(() => {
      this.ledger.cleanModes(agents);
      for (const id of new Set([...previous.keys(), ...agents.keys()])) {
        if (previous.get(id) !== agents.get(id)) {
          this.db.remove("agents", id);
          const next = agents.get(id);
          if (next && previous.has(id))
            this.db.publish({
              type: "agent",
              status: initialStatus(id, next.label),
              quota: { kind: "unknown" },
            });
        }
        if (!agents.has(id)) this.db.publish({ type: "agent_removed", agentId: id });
      }
    });
    for (const id of this.loginRevisions.keys())
      if (!agents.has(id)) this.loginRevisions.delete(id);
    this.runtime.agents = agents;
    return Promise.all([
      this.stopServices(({ connection: c }) => agents.get(c.agentId) !== c.factory),
      ...[...this.idle]
        .filter(([, c]) => agents.get(c.agentId) !== c.factory)
        .map(([id]) => this.discard(id)),
    ]);
  }
  factory(id: string) {
    return requireValue(this.runtime.agents.get(id), "unknown_agent");
  }
  async trusted(root: string) {
    const real = await this.checkFolder(root);
    if (!real) throw new Error("folder_missing");
    if (pathKey(real) !== pathKey(root) || !this.ledger.project(real).trusted)
      throw new Error("untrusted_project");
    return real;
  }
  async checkFolder(root: string) {
    const copy = this.runtime.copies.record(root);
    if (copy) return this.runtime.copies.check(copy);
    const real = await canonical(root).catch(() => undefined);
    const valid = real && pathKey(real) === pathKey(root) ? real : undefined;
    this.ledger.folder(root, !valid);
    return valid;
  }
  private async acquireProbe(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.inspecting < this.runtime.probeLimit) {
      this.inspecting++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.delete(start);
        reject(signal.reason);
      };
      this.waiting.add(start);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  private startWaitingChecks() {
    while (this.inspecting < this.runtime.probeLimit && this.waiting.size) {
      const next = this.waiting.values().next().value;
      if (!next) break;
      this.waiting.delete(next);
      this.inspecting++;
      next();
    }
  }
  setTaskLimit(limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 6) throw new Error("invalid_concurrency");
    this.runtime.sharedLimit = true;
    this.runtime.limit = limit;
    this.runtime.probeLimit = Math.min(2, limit);
    this.startWaitingChecks();
    this.schedule();
  }
  activeChecks() {
    return [...this.checks].flatMap(([checkId, { agent, agentId, kind, controller }]) => {
      const pid = agent.processId;
      if (!pid || controller.signal.aborted) return [];
      return [
        {
          checkId,
          pid,
          agentId,
          kind,
          async stop() {
            controller.abort(new AgentError("cancelled"));
          },
        },
      ];
    });
  }
  async inspect(command: ProjectAction, root?: string, loginSignal?: AbortSignal) {
    const factory = this.factory(command.agentId);
    // Never expose a login or logout operation as a stoppable check.
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.shutdown.signal,
      controller.signal,
      ...(loginSignal ? [loginSignal] : []),
    ]);
    await this.acquireProbe(signal);
    let temp: string | undefined;
    try {
      signal.throwIfAborted();
      if (root) await this.trusted(root);
      else temp = await mkdtemp(join(this.runtime.data, "probe-"));
      signal.throwIfAborted();
      if (command.type === "login" || command.type === "logout")
        await this.stopServices(({ connection: c }) => c.agentId === command.agentId);
      if (command.type !== "refresh_quota") await this.refreshConnections(command.agentId);
      const revision = this.loginRevisions.get(command.agentId);
      const check = () => {
        if (this.agents.get(command.agentId) !== factory) throw new Error("agent_changed");
      };
      signal.throwIfAborted();
      check();
      const agent = factory(root ?? requireValue(temp), () => {});
      const checkId = randomUUID();
      if (command.type === "inspect" || command.type === "refresh_quota") {
        this.checks.set(checkId, {
          agent,
          agentId: command.agentId,
          kind: command.type === "inspect" ? "inspect" : "quota",
          controller,
        });
      }
      let closing: Promise<void> | undefined;
      const close = () => (closing ??= agent.close());
      const cancel = () => {
        void close().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await agent.status();
        signal.throwIfAborted();
        check();
        if (command.type === "login") await agent.login(command.methodId);
        if (command.type === "logout") await agent.logout();
        // After authentication succeeds, cancelling an optional status or
        // quota read must not turn that success into a cancelled sign-in.
        const status = await agent.status();
        if (command.type === "inspect" && revision === this.loginRevisions.get(command.agentId))
          await this.stopServices(
            ({ connection: c }) =>
              c.agentId === command.agentId &&
              (status.login === "unauthenticated" ||
                !!(c.sessionId && agent.checkSession?.(c.sessionId))),
          );
        const quota = await agent.quota();
        if (command.type !== "login") signal.throwIfAborted();
        check();
        if (revision === this.loginRevisions.get(command.agentId))
          this.db.transaction(() => this.ledger.saveAgent({ status, quota }));
        return { status, quota };
      } finally {
        this.checks.delete(checkId);
        signal.removeEventListener("abort", cancel);
        await close();
      }
    } finally {
      this.inspecting--;
      this.startWaitingChecks();
      if (temp) await rm(temp, { force: true, recursive: true, maxRetries: 5 });
    }
  }
  schedule() {
    if (this.closing) return;
    const ahead: Pick<Job, "taskId" | "workDir">[] = [...this.jobs.values()].filter(
      (j) => j.mode !== "readOnly",
    );
    for (const queued of this.db.all("turns")) {
      if (queued.turn.state !== "queued") continue;
      const task = this.ledger.task(queued.turn.taskId);
      if (
        task.state !== "queued" ||
        this.jobs.has(task.taskId) ||
        task.turnId !== queued.turn.turnId
      )
        continue;
      if (this.runtime.allowedAgent && !this.runtime.allowedAgent(task.projectDir, task.agentId)) {
        this.db.transaction(() =>
          this.ledger.finish(task, "stopped", "agent_disabled_for_project"),
        );
        continue;
      }
      const reading = task.sideOf || queued.plan.readNotice;
      const waitingFor = reading
        ? undefined
        : ahead.findLast((j) => overlaps(j.workDir, task.workDir) && j.taskId !== task.taskId)
            ?.taskId;
      if (task.waitingFor !== waitingFor) {
        task.waitingFor = waitingFor;
        this.db.transaction(() => this.ledger.saveTask(task));
      }
      // Reducing the budget only affects admission. A running task is
      // never killed and replayed just to switch the queue to serial.
      if (this.runtime.sharedLimit && this.jobs.size >= this.runtime.limit) {
        if (!reading) ahead.push(task);
        continue;
      }
      if (reading) {
        if (this.reading >= 2 || this.reserved(task.workDir)) continue;
      } else {
        if (
          task.delegate &&
          [...this.jobs.values()].filter((j) => j.helper).length >=
            Math.min(2, Math.max(1, this.runtime.limit - 1))
        )
          continue;
        ahead.push(task);
        if (this.full || waitingFor || this.occupied(task.workDir) || this.blocked(task.workDir))
          continue;
      }
      const { taskId, turnId, workDir } = task;
      const row = this.ledger.turn(taskId, turnId);
      this.db.transaction(() => {
        row.turn.startedAt = Date.now();
        task.startedAt = row.turn.startedAt;
        this.ledger.move(task, row, "running");
      });
      const job: Job = {
        taskId,
        turnId,
        workDir,
        controller: new AbortController(),
        helper: !!task.delegate,
        limitedNotice: limitedNotice(row),
        mode: reading ? "readOnly" : (row.turn.mode ?? "do"),
      };
      this.jobs.set(taskId, job);
      job.done = this.run(job, task).finally(() => {
        this.jobs.delete(taskId);
        if (!this.closing) {
          this.runtime.deliver(taskId);
          this.runtime.completed(taskId, turnId);
        }
        this.schedule();
      });
    }
  }
  live(taskId: string) {
    const job = this.jobs.get(taskId);
    if (!job || job.abort || job.settling || !job.agent) throw new Error("task_not_running");
    return job.agent;
  }
  reconsider(taskId: string) {
    const job = this.jobs.get(taskId);
    if (!job || job.abort || job.settling) return;
    job.modeVersion = (job.modeVersion ?? 0) + 1;
    for (const entry of this.db.all("entries", taskId)) {
      if (
        entry.turnId === job.turnId &&
        entry.kind === "approval" &&
        entry.approval.status === "pending"
      )
        this.review(job, entry.approval);
    }
  }
  private review(job: Job, approval: Approval) {
    const { modeVersion, agent, taskId, turnId } = job;
    const task = this.ledger.task(taskId);
    const permission = task.permission;
    if (this.delegates?.apps.approvals.owns(job.taskId, approval.requestId)) return;
    if (approval.scope || job.limitedNotice || !agent || permission === "ask" || job.mode !== "do")
      return;
    const decide = async () => {
      if (task.workspace?.kind === "copy") await this.trusted(task.workDir);
      if (permission === "auto") return agent.review(approval);
      if (
        permission === "edit" &&
        (protectedPath(task.projectDir) || !(await safeEdit(task.workDir, approval)))
      )
        return;
      return approval.options.find((o) => o.kind === "allow_once")?.optionId;
    };
    void decide()
      .then((optionId) => {
        if (
          !optionId ||
          job.abort ||
          job.settling ||
          this.jobs.get(taskId) !== job ||
          modeVersion !== job.modeVersion
        )
          return;
        const matches = approval.options.filter((o) => o.optionId === optionId);
        if (matches.length !== 1) return;
        const option = matches[0];
        if (
          !option ||
          !(
            option.kind === "allow_once" ||
            (permission === "auto" && option.kind === "reject_once")
          )
        )
          return;
        const current = this.ledger.task(taskId);
        if (current.turnId !== turnId || current.permission !== permission) return;
        const entry = this.db
          .all("entries", taskId)
          .find(
            (e) =>
              e.turnId === turnId &&
              e.kind === "approval" &&
              e.approval.requestId === approval.requestId,
          );
        if (entry?.kind !== "approval" || entry.approval.status !== "pending") return;
        this.db.transaction(() => {
          this.ledger.saveEntry({
            ...entry,
            approval: {
              ...entry.approval,
              automatic: true,
              status: "answered",
              selected: optionId,
            },
          });
          this.ledger.refreshWaiting(current);
        });
        agent.approve(approval.requestId, optionId);
      })
      .catch(() => {
        /* Leave an inconclusive decision for the user. */
      });
  }
  activeProcesses() {
    return [...this.jobs.values()].flatMap(({ taskId, turnId, agent, abort, settling }) => {
      const pid = agent?.processId;
      return !abort && !settling && pid ? [{ taskId, turnId, pid }] : [];
    });
  }
  steering(taskId: string) {
    const job = this.jobs.get(taskId);
    return job && !job.abort && !job.settling ? job.steering : undefined;
  }
  async stop(taskId: string, state: "interrupted" | "stopped", advance = false, force = false) {
    const job = this.jobs.get(taskId);
    if (!job) throw new Error("task_not_running");
    job.advance = advance;
    if (job.abort) return job.done;
    job.abort = state;
    job.controller.abort();
    if (job.settling) {
      await job.done;
      await this.discard(taskId);
      return;
    }
    try {
      if (force) await job.agent?.close();
      else await job.agent?.stop();
    } finally {
      await job.done;
    }
  }
  async close() {
    this.closing = true;
    this.shutdown.abort(new AgentError("cancelled"));
    const jobs = [...this.jobs.values()];
    for (const key of this.idle.keys()) this.discard(key);
    await Promise.allSettled([
      this.stopServices(() => true),
      ...jobs.map((j) => (j.settling ? j.done : this.stop(j.taskId, "interrupted"))),
      ...this.disposing,
    ]);
  }
  private async session(connection: Connection, task: Task, mode: AgentMode) {
    const { agent } = connection;
    const row = this.ledger.turn(task.taskId, task.turnId);
    const { sessionId, cursor } = row.plan;
    if (
      row.plan.restartAction === "resume" &&
      (!sessionId || !(await agent.status()).capabilities.resume)
    )
      throw new AgentError("unsupported");
    const original = row.plan.sourceSession ?? sessionId;
    if (original && agent.checkSession) {
      const challenge = agent.checkSession(original, row.plan.approved);
      if (challenge) {
        row.plan.challenge = challenge;
        this.db.transaction(() => this.ledger.saveTurn(row));
        throw new AgentError("account_changed");
      }
    }
    let id: string;
    if (connection.sessionId) id = connection.sessionId;
    else if (sessionId && cursor) {
      try {
        if (!(await agent.status()).capabilities.fork && row.plan.fallbackText)
          throw new AgentError("fork_unavailable");
        id = await agent.fork(sessionId, cursor, mode);
        row.plan.omitted = undefined;
      } catch (error) {
        if (!row.plan.fallbackText || reasonOf(error) !== "fork_unavailable") throw error;
        id = await agent.newSession(task.settings, mode);
        row.plan.text = row.plan.fallbackText;
      }
      row.plan.fallbackText = undefined;
    } else if (sessionId) {
      const { login, capabilities } = await agent.status();
      if (!capabilities.resume) throw new AgentError("session_lost");
      try {
        id = await agent.resume(sessionId, mode);
      } catch (error) {
        // A vendor that says it is signed in and still asks for a login refuses this
        // conversation. Asking the user to sign in again would never end.
        // An unsupported working mode is not a lost conversation: it passes through.
        if (login === "authenticated" && reasonOf(error) === "login_required")
          throw new AgentError("session_lost");
        throw error;
      }
    } else id = await agent.newSession(task.settings, mode);
    connection.sessionId = id;
    this.db.transaction(() => {
      const current = this.ledger.task(task.taskId);
      current.sessionId = id;
      this.db.remove("contexts", task.taskId);
      this.db.remove("branches", task.taskId);
      row.turn.sessionId = id;
      this.ledger.saveTask(current);
      this.ledger.saveTurn(row);
    });
    if (task.modelId) await agent.setModel(task.modelId);
    if (Object.keys(task.settings).length) await agent.setConfig(task.settings);
    return row.plan;
  }
  async capture(job: Pick<Job, "taskId" | "turnId">, store: Snapshots, side: "after" | "recovery") {
    const snapshot = await store.take({
      phase: side,
      onProgress: this.ledger.progress(job.taskId, job.turnId),
    });
    const start = this.ledger.turn(job.taskId, job.turnId).turn.before;
    const delta = start ? await store.changes(start, snapshot.id) : undefined;
    this.db.transaction(() => {
      const row = this.ledger.turn(job.taskId, job.turnId);
      const task = this.ledger.task(job.taskId);
      this.runtime.copies.remember(task, snapshot.id);
      if (delta) {
        row.changes = delta.changes.map(({ path, additions, deletions }) => ({
          path,
          additions,
          deletions,
        }));
        row.summary = summarize(row);
      }
      if (delta && task.turnId === job.turnId) {
        if (delta.changes.length) this.runtime.copies.changed(task);
        task.summary = row.summary;
        this.ledger.saveTask(task);
      }
      if (side === "recovery") row.turn.mayIncludeUserChanges = true;
      row.turn.after = snapshot.id;
      const skips = [...row.turn.skipped, ...snapshot.skipped];
      row.turn.skipped = [...new Map(skips.map((s) => [`${s.path}\0${s.reason}`, s])).values()];
      this.ledger.saveTurn(row);
    });
  }
  private async run(job: Job, task: Task) {
    let state: TaskState = "failed",
      reason = "agent_failed",
      resetsAt: string | undefined;
    let store: Snapshots | undefined;
    let before = false;
    let cleanupFailed = false;
    let agentEndedAt: number | undefined;
    let connection: Connection | undefined;
    const signals = new Signals();
    const saveText = (e: Extract<Parameters<AgentSink>[0], { type: "message" }>) =>
      this.ledger.agentEvent(job.taskId, job.turnId, e, false);
    try {
      this.factory(task.agentId);
      this.delegates?.beforeStart(task);
      task = await this.ledger.prepareCopy(this.runtime.copies, task, job.controller.signal);
      const root = await this.trusted(job.workDir);
      if (job.mode !== "readOnly") {
        store = await this.runtime.initialBackup.run(
          task,
          () => this.runtime.snapshots(root),
          job.controller.signal,
        );
        before = !!store;
        if (job.abort) return;
        if (!before && task.workspace?.kind === "copy")
          this.db.transaction(() => this.runtime.copies.changed(this.ledger.task(task.taskId)));
        await this.trusted(root);
      }
      if (job.abort) return;
      const { commandId, seedId } = this.ledger.turn(job.taskId, job.turnId).plan;
      const command = commandId ? this.db.get("commands", commandId)?.command : undefined;
      if (command?.type === "create" && command.copy?.setupPlanId) {
        if (!store || job.mode !== "do" || !this.runtime.setupCopy)
          throw new AgentError("unsupported");
        try {
          await this.runtime.setupCopy(task, command.copy.setupPlanId, job.controller.signal);
          await this.trusted(root);
        } catch {
          reason = "prepare_failed";
          return;
        }
        if (job.abort) return;
      }
      if (seedId) {
        if (job.mode !== "do") throw new AgentError("unsupported");
        store ??= await this.runtime.snapshots(root);
        if (job.abort) return;
        try {
          const seed = await requireValue(this.runtime.resolveSeed)(seedId, job.controller.signal);
          if (job.abort) return;
          const folder = await store.seed(seed, job.controller.signal, (dirs) => {
            this.db.transaction(() => {
              const row = this.ledger.turn(job.taskId, job.turnId);
              row.seedDirs = dirs;
              this.ledger.saveTurn(row);
            });
          });
          this.db.transaction(() => {
            const row = this.ledger.turn(job.taskId, job.turnId);
            row.plan.seedFolder = folder;
            row.plan.seedId = undefined;
            this.ledger.seeds.assign(job.taskId);
            this.ledger.saveTurn(row);
          });
        } catch {
          reason = "seed_unavailable";
          return;
        }
        if (job.abort) return;
        await this.trusted(root);
        if (job.abort) return;
      }
      const completed = new Set<string>();
      let planDone = 0;
      let sideAnswer: string | undefined;
      const emit: AgentSink = (event, receivedBeforeStop) => {
        if (
          (job.abort && !receivedBeforeStop && event.type !== "tokens") ||
          job.settling ||
          this.jobs.get(job.taskId) !== job
        )
          return;
        if (event.type === "message") return signals.message(event, saveText);
        if ((event.type === "plan" || event.type === "plan_exit") && event.markdown)
          event = { ...event, markdown: withoutMarkers(event.markdown) };
        if (job.mode === "readOnly" && (event.type === "plan" || event.type === "plan_exit")) {
          // A peer may send both a preview and the final exit request.
          if (event.type === "plan" && event.removed) sideAnswer = undefined;
          else if (event.markdown?.trim()) sideAnswer = event.markdown;
          return;
        }
        const registered = !task.sideOf && !!connection && this.current(connection);
        if (event.type === "approval" && job.mode !== "do")
          event = { type: "approval", approval: restrictedApproval(event.approval) };
        if (event.type === "approval" && event.approval.automatic) {
          const approval = event.approval;
          // Only publish the final refusal. No observer may race an automatic answer.
          this.ledger.agentEvent(
            job.taskId,
            job.turnId,
            { type: "approval", approval },
            registered,
          );
          if (!job.abort && job.agent) {
            if (approval.selected) job.agent.approve(approval.requestId, approval.selected);
            else job.agent.cancelPermission(approval.requestId);
          }
          return;
        }
        this.ledger.agentEvent(job.taskId, job.turnId, event, registered);
        if (job.abort) return;
        if (event.type === "command_wait" && event.promptReady)
          this.runtime.deliver(job.taskId, true);
        if (event.type === "approval") this.review(job, event.approval);
        if (registered && event.type === "quota") this.runtime.quota(task.agentId, event.quota);
        if (
          event.type === "tool" &&
          event.status === "completed" &&
          !completed.has(event.toolCallId)
        ) {
          completed.add(event.toolCallId);
          this.runtime.deliver(job.taskId, true);
        } else if (event.type === "plan") {
          const n = event.steps.filter((s) => s.status === "completed").length;
          if (n > planDone) this.runtime.deliver(job.taskId, true);
          planDone = n;
        }
      };
      connection = await this.connect(job, task, root, emit);
      if (!connection) return;
      const { agent } = connection;
      job.agent = agent;
      if (job.abort) return;
      const initial = await agent.status();
      if (job.abort) return;
      if (!task.sideOf && this.current(connection))
        this.db.transaction(() =>
          this.ledger.saveAgent({ status: initial, quota: { kind: "unknown" } }),
        );
      if (job.mode !== "do" && !initial.capabilities[job.mode]) throw new AgentError("unsupported");
      if (
        initial.login === "unauthenticated" &&
        (task.sessionId ||
          this.ledger.turn(job.taskId, job.turnId).plan.sourceSession ||
          this.ledger.turn(job.taskId, job.turnId).plan.goalId)
      )
        throw new AgentError("login_required");
      if (this.delegates && initial.capabilities.mcp && agent.bindTools) {
        const bound = connection;
        job.bound = true;
        agent.bindTools(
          this.delegates.binding(
            task,
            job.mode,
            () =>
              this.current(bound) &&
              job.steering !== undefined &&
              this.jobs.get(job.taskId) === job &&
              !job.settling &&
              !job.abort,
            job.controller.signal,
          ),
        );
      }
      const plan = await this.session(connection, task, job.mode);
      if (job.abort) return;
      const status = await agent.status();
      const quota = task.sideOf ? task.quota : await agent.quota();
      if (job.abort) return;
      this.db.transaction(() => {
        const current = this.ledger.task(job.taskId);
        status.capabilities.compact = current.commands.some((c) => c.name === "compact");
        if (!task.sideOf && connection && this.current(connection))
          this.ledger.saveAgent({ status, quota });
        current.quota = quota;
        current.configOptions = status.configOptions;
        this.ledger.saveTask(current);
      });
      if (plan.goalId || plan.restartAction) {
        if (status.login === "unauthenticated") throw new AgentError("login_required");
        if (exhausted(quota)) throw new AgentError("quota_exhausted");
      }
      if (this.ledger.task(task.taskId).permission === "auto" && !status.capabilities.autoReview)
        throw new AgentError("unsupported");
      if (plan.compact && !this.ledger.task(task.taskId).commands.some((c) => c.name === "compact"))
        throw new AgentError("unsupported");
      // A "now" message may have arrived during initialization. If no
      // steering is possible, stop before issuing a superseded prompt.
      if (!status.capabilities.steer) {
        job.steering = false;
        this.runtime.deliver(job.taskId);
        if (job.abort) return;
      }
      let text = plan.seedFolder
        ? `${plan.text}\n\n本次工具自带的文件在工作目录下的子文件夹 ${JSON.stringify(plan.seedFolder)} 中。`
        : plan.text;
      this.delegates?.beforeStart(task);
      this.delegates?.started(task.taskId);
      if (plan.notices) {
        // The user may have answered or stopped a helper during session startup.
        const notices = this.delegates?.relevant(job.taskId, plan.notices);
        if (!notices?.length) {
          state = "completed";
          reason = "end_turn";
          return;
        }
        const updates = notices.map(({ child, state, appWait }) =>
          appWait ? { taskId: child, state } : { helper: child, state },
        );
        text += `\n${JSON.stringify(updates)}`;
      }
      if (job.mode === "do" && !job.limitedNotice) this.delegates?.startTools(task.taskId);
      if (plan.awaitingPrompt) {
        const { db } = this.ledger;
        db.transaction(() => {
          const row = this.ledger.turn(job.taskId, job.turnId);
          row.plan.awaitingPrompt = undefined;
          db.put("turns", job.turnId, row, job.taskId);
          if (row.turn.helperNotice) db.helpers.wake(job.taskId);
        });
      }
      const prompt = agent.prompt(
        signals.prompt(
          job.mode === "readOnly"
            ? `请直接回答下面的问题，不要写方案、修改文件或开始实施。\n${text}`
            : text,
          !!plan.goalId,
          plan.report === "if_needed" && job.mode !== "plan",
        ),
        plan.attachments,
      );
      job.steering = status.capabilities.steer;
      this.runtime.deliver(job.taskId);
      try {
        reason = await prompt;
      } finally {
        agentEndedAt = Date.now();
      }
      if (!job.abort && reason === "end_turn" && sideAnswer)
        signals.message({ type: "message", role: "assistant", text: sideAnswer }, saveText);
      state = reason === "end_turn" ? "completed" : reason === "cancelled" ? "stopped" : "failed";
    } catch (e) {
      reason = reasonOf(e);
      if (e instanceof AgentError) {
        if (e.message === "cancelled") state = "stopped";
        if (e.message === "quota_exhausted" || e.message === "login_required") {
          state = e.message;
          resetsAt = e.resetsAt;
        }
      }
    } finally {
      job.settling = true;
      const hasService = this.ledger
        .task(job.taskId)
        .backgroundCommands?.some((c) => c.turnId === job.turnId);
      const keep =
        hasService &&
        connection &&
        job.mode === "do" &&
        this.current(connection) &&
        state === "completed" &&
        !job.abort &&
        !this.closing;
      if (keep && connection) this.keepService(job, connection);
      this.delegates?.started(job.taskId);
      this.delegates?.revoke(job.taskId);
      try {
        await this.delegates?.drain(job.taskId);
      } catch {
        state = "failed";
        cleanupFailed = true;
        reason = "tree_termination_failed";
      }
      const outcome = signals.finish(saveText);
      if (agentEndedAt !== undefined)
        this.ledger.agentEnded(job.taskId, job.turnId, agentEndedAt, before);
      try {
        if (keep) {
          if (cleanupFailed || job.abort) await this.stopServices((s) => s.turnId === job.turnId);
        } else if (
          !hasService &&
          job.mode === "do" &&
          connection &&
          // The MCP lease is already revoked. A suggestion-only listener is
          // never reused for a new turn, and expires after two seconds.
          (!job.bound || connection.suggestions) &&
          this.current(connection) &&
          state === "completed" &&
          !job.abort &&
          !this.closing &&
          (this.runtime.idleTimeoutMs > 0 || connection.suggestions)
        )
          this.park(job.taskId, connection);
        else {
          await job.agent?.close();
          if (hasService)
            this.db.transaction(() =>
              this.ledger.clearCommands(this.ledger.task(job.taskId), job.turnId),
            );
        }
      } catch {
        state = "failed";
        cleanupFailed = true;
        reason = "tree_termination_failed";
      }
      if (store && before && !cleanupFailed) {
        try {
          await this.capture(job, store, "after");
        } catch {
          await this.stopServices((s) => s.turnId === job.turnId);
          await this.discard(job.taskId);
          job.advance = false;
          if (state !== "quota_exhausted" && state !== "login_required") {
            state = "failed";
            reason = "snapshot_failed";
          }
        }
      }
      this.db.transaction(() => {
        const current = this.ledger.task(job.taskId);
        if (current.turnId === job.turnId && active(current.state)) {
          this.ledger.finish(
            current,
            cleanupFailed ? state : (job.abort ?? state),
            cleanupFailed ? reason : (job.abort ?? reason),
            job.abort ? undefined : resetsAt,
            job.advance,
            outcome,
          );
        }
      });
    }
  }
}

// A file undo invalidates the old session's history. Prefer a real cursor
// at the preceding message; otherwise start clean with retained text only.
export function continuation(
  ledger: Ledger,
  task: Task,
  text: string,
  attachments?: import("@olivercode/contracts").Attachment[],
): {
  text: string;
  sessionId?: string;
  cursor?: Cursor;
  fallbackText?: string;
  omitted?: string[];
} {
  const turns = ledger.db.all("turns", task.taskId);
  const context = ledger.db.get("contexts", task.taskId);
  if (context === "clear") return { text };
  const point = ledger.db.get("branches", task.taskId);
  if (point) {
    const history = portable(ledger, task, text, attachments);
    return { text, ...point, fallbackText: history.text, omitted: history.omitted };
  }
  if (
    context === "history" ||
    (task.sessionId && ledger.db.get("agents", task.agentId)?.status.capabilities.resume === false)
  )
    return portable(ledger, task, text, attachments);
  const last = turns.at(-1);
  const partial = turns.some((r) => !r.turn.undone && r.turn.undonePaths.length > 0);
  if (task.sessionId || (!partial && !turns.some((row) => row.turn.undone || row.plan.rebuilt))) {
    return { text, sessionId: task.sessionId };
  }
  const retained = turns.filter((row) => !row.turn.undone && !row.turn.undonePaths.length);
  const previous = retained.at(-1)?.turn;
  const all = ledger.db.all("entries", task.taskId);
  const floor = all.findLastIndex((e) => e.kind === "divider" && e.divider === "context_cleared");
  const entries = all.slice(floor + 1);
  const end = entries.findLast(
    (e): e is Extract<Entry, { kind: "cursor" }> =>
      e.kind === "cursor" &&
      e.turnId === previous?.turnId &&
      e.cursor.canFork &&
      e.cursor.anchor?.position === "after",
  );
  if (
    !entries.some(
      (e) =>
        e.kind === "divider" &&
        (e.divider === "agent_changed" || e.divider === "session_disconnected"),
    ) &&
    !partial &&
    last?.turn.undone &&
    end &&
    previous?.sessionId &&
    turns.slice(0, retained.length).every((r) => !r.turn.undone)
  )
    return { text, sessionId: previous.sessionId, cursor: end.cursor };
  const { text: history, omitted } = portable(ledger, task, text, attachments);
  return {
    omitted,
    text: partial
      ? `有一轮改动已部分撤回，请先检查当前文件，以磁盘内容为准。\n${history}`
      : history,
  };
}
