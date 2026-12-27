import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Agent, AgentError, type AgentEvent, type AgentFactory } from "@olivercode/agents";
import type { Command, Cursor, Entry, Task, TaskState } from "@olivercode/contracts";
import { canonical, type Snapshots } from "@olivercode/snapshots";
import { type Ledger, requireValue } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import { active } from "./state.ts";

interface Job {
  taskId: string;
  turnId: string;
  workDir: string;
  agent?: Agent;
  controller: AbortController;
  abort?: "stopped" | "interrupted";
  done?: Promise<void>;
  settling?: boolean;
}
interface Connection {
  agent: Agent;
  workDir: string;
  agentId: string;
  sessionId?: string;
  route: { emit?: (event: AgentEvent) => void };
  timer?: NodeJS.Timeout;
}
type ProjectAction = Extract<Command, { type: "inspect" | "login" | "logout" | "refresh_quota" }>;
export interface Runtime {
  agents: ReadonlyMap<string, AgentFactory>;
  snapshots: (root: string) => Promise<Snapshots>;
  limit: number;
  data: string;
  probeLimit: number;
  idleTimeoutMs: number;
}
export function reasonOf(error: unknown) {
  return error instanceof AgentError ? error.message : "operation_failed";
}
export class Scheduler {
  private readonly jobs = new Map<string, Job>();
  private readonly locked = new Set<string>();
  private readonly ledger: Ledger;
  private readonly runtime: Runtime;
  private closing = false;
  private inspecting = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly idle = new Map<string, Connection>();
  private readonly disposing = new Set<Promise<void>>();
  private discard(taskId: string) {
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
  private async connect(job: Job, task: Task, root: string, emit: (event: AgentEvent) => void) {
    const saved = this.idle.get(task.taskId);
    const plan = this.ledger.turn(task.taskId, task.turnId).plan;
    if (
      saved?.sessionId &&
      saved.sessionId === plan.sessionId &&
      !plan.cursor &&
      saved.workDir === root &&
      saved.agentId === task.agentId
    ) {
      this.idle.delete(task.taskId);
      clearTimeout(saved.timer);
      saved.route.emit = emit;
      return saved;
    }
    await this.discardProject(root);
    if (job.abort) return;
    const route = { emit };
    const connection: Connection = {
      agentId: task.agentId,
      workDir: root,
      route,
      agent: this.factory(task.agentId)(root, (e) => route.emit?.(e)),
    };
    return connection;
  }
  private park(taskId: string, connection: Connection) {
    connection.route.emit = undefined;
    connection.timer = setTimeout(() => this.discard(taskId), this.runtime.idleTimeoutMs);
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
      [...this.jobs.values()].some((j) => overlaps(j.workDir, root)) ||
      [...this.locked].some((p) => overlaps(p, root))
    );
  }
  private get full() {
    return this.jobs.size + this.locked.size >= this.runtime.limit;
  }
  private blocked(root: string) {
    return this.db.all("projects").some((p) => p.recoveryPending && overlaps(p.projectDir, root));
  }
  reserve(root: string, recovery = false) {
    if (this.closing || this.occupied(root) || (!recovery && this.blocked(root)) || this.full)
      throw new Error("project_busy");
    this.locked.add(root);
    return () => {
      this.locked.delete(root);
      this.schedule();
    };
  }
  factory(id: string) {
    return requireValue(this.runtime.agents.get(id), "unknown_agent");
  }
  async trusted(root: string) {
    const real = await canonical(root);
    if (pathKey(real) !== pathKey(root) || !this.ledger.project(real).trusted)
      throw new Error("untrusted_project");
    return real;
  }
  async inspect(command: ProjectAction, root?: string) {
    const factory = this.factory(command.agentId);
    if (this.inspecting >= this.runtime.probeLimit)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.inspecting++;
    let temp: string | undefined;
    try {
      if (this.closing) throw new Error("engine_closed");
      if (root) await this.trusted(root);
      else temp = await mkdtemp(join(this.runtime.data, "probe-"));
      if (command.type === "login" || command.type === "logout")
        await Promise.all(
          [...this.idle]
            .filter(([, item]) => item.agentId === command.agentId)
            .map(([id]) => this.discard(id)),
        );
      const agent = factory(root ?? requireValue(temp), () => {});
      try {
        await agent.status();
        if (command.type === "login") await agent.login(command.methodId);
        if (command.type === "logout") await agent.logout();
        const status = await agent.status();
        const quota = await agent.quota();
        this.db.transaction(() => this.ledger.saveAgent({ status, quota }));
      } finally {
        await agent.close();
      }
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.inspecting--;
      if (temp) await rm(temp, { force: true, recursive: true, maxRetries: 5 });
    }
  }
  schedule() {
    if (this.closing) return;
    for (const queued of this.db.all("turns")) {
      if (queued.turn.state !== "queued") continue;
      const task = this.ledger.task(queued.turn.taskId);
      if (this.full) break;
      if (task.state !== "queued" || this.occupied(task.workDir) || this.blocked(task.workDir))
        continue;
      const { taskId, turnId, workDir } = task;
      const row = this.ledger.turn(taskId, turnId);
      this.db.transaction(() => {
        row.turn.startedAt = Date.now();
        this.ledger.move(task, row, "running");
      });
      const job: Job = { taskId, turnId, workDir, controller: new AbortController() };
      this.jobs.set(taskId, job);
      job.done = this.run(job, task).finally(() => {
        this.jobs.delete(taskId);
        this.schedule();
      });
    }
  }
  live(taskId: string) {
    const job = this.jobs.get(taskId);
    if (!job || job.abort || job.settling || !job.agent) throw new Error("task_not_running");
    return job.agent;
  }
  async stop(taskId: string, state: "interrupted" | "stopped") {
    const job = this.jobs.get(taskId);
    if (!job || job.settling) throw new Error("task_not_running");
    job.abort = state;
    job.controller.abort();
    try {
      await job.agent?.stop();
    } finally {
      await job.done;
    }
  }
  async close() {
    this.closing = true;
    const jobs = [...this.jobs.values()];
    for (const key of this.idle.keys()) this.discard(key);
    await Promise.allSettled([
      ...jobs.map((j) => (j.settling ? j.done : this.stop(j.taskId, "interrupted"))),
      ...this.disposing,
    ]);
  }
  private async session(connection: Connection, task: Task) {
    const { agent } = connection;
    const row = this.ledger.turn(task.taskId, task.turnId);
    const { sessionId, cursor } = row.plan;
    let id: string;
    if (connection.sessionId) id = connection.sessionId;
    else if (sessionId && cursor) id = await agent.fork(sessionId, cursor);
    else if (sessionId) id = await agent.resume(sessionId);
    else id = await agent.newSession(task.settings);
    connection.sessionId = id;
    this.db.transaction(() => {
      const current = this.ledger.task(task.taskId);
      current.sessionId = id;
      row.turn.sessionId = id;
      this.ledger.saveTask(current);
      this.ledger.saveTurn(row);
    });
    if (task.modelId) await agent.setModel(task.modelId);
    if (Object.keys(task.settings).length) await agent.setConfig(task.settings);
    return row.plan;
  }
  async capture(
    job: Pick<Job, "taskId" | "turnId" | "controller">,
    store: Snapshots,
    side: "before" | "after" | "recovery",
  ) {
    const snapshot = await store.take({
      phase: side,
      onProgress: this.ledger.progress(job.taskId, job.turnId),
      signal: side === "before" ? job.controller.signal : undefined,
    });
    this.db.transaction(() => {
      const row = this.ledger.turn(job.taskId, job.turnId);
      if (side === "recovery") row.turn.mayIncludeUserChanges = true;
      row.turn[side === "before" ? "before" : "after"] = snapshot.id;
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
    let connection: Connection | undefined;
    try {
      const root = await this.trusted(job.workDir);
      store = await this.runtime.snapshots(root);
      if (job.abort) return;
      await this.capture(job, store, "before");
      before = true;
      if (job.abort) return;
      await this.trusted(root);
      if (job.abort) return;
      const emit = (event: AgentEvent) => {
        if (!job.abort && !job.settling && this.jobs.get(job.taskId) === job)
          this.ledger.agentEvent(job.taskId, job.turnId, event);
      };
      connection = await this.connect(job, task, root, emit);
      if (!connection) return;
      const { agent } = connection;
      job.agent = agent;
      const initial = await agent.status();
      if (job.abort) return;
      this.db.transaction(() =>
        this.ledger.saveAgent({ status: initial, quota: { kind: "unknown" } }),
      );
      const plan = await this.session(connection, task);
      if (job.abort) return;
      const status = await agent.status();
      const quota = await agent.quota();
      if (job.abort) return;
      this.db.transaction(() => {
        this.ledger.saveAgent({ status, quota });
        const current = this.ledger.task(job.taskId);
        current.quota = quota;
        current.configOptions = status.configOptions;
        this.ledger.saveTask(current);
      });
      reason = await agent.prompt(plan.text, plan.attachments);
      state = reason === "end_turn" ? "completed" : reason === "cancelled" ? "stopped" : "failed";
    } catch (e) {
      reason = reasonOf(e);
      if (e instanceof AgentError) {
        if (e.message === "quota_exhausted" || e.message === "login_required") {
          state = e.message;
          resetsAt = e.resetsAt;
        }
      }
    } finally {
      job.settling = true;
      try {
        if (
          connection &&
          state === "completed" &&
          !job.abort &&
          !this.closing &&
          this.runtime.idleTimeoutMs > 0
        )
          this.park(job.taskId, connection);
        else await job.agent?.close();
      } catch {
        state = "failed";
        cleanupFailed = true;
        reason = "tree_termination_failed";
      }
      if (store && before && !cleanupFailed) {
        try {
          await this.capture(job, store, "after");
        } catch {
          await this.discard(job.taskId);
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
): { text: string; sessionId?: string; cursor?: Cursor } {
  const turns = ledger.db.all("turns", task.taskId);
  const last = turns.at(-1);
  const partial = turns.some((r) => !r.turn.undone && r.turn.undonePaths.length > 0);
  if (task.sessionId || (!partial && !turns.some((row) => row.turn.undone || row.plan.rebuilt))) {
    return { text, sessionId: task.sessionId };
  }
  const retained = turns.filter((row) => !row.turn.undone && !row.turn.undonePaths.length);
  const previous = retained.at(-1)?.turn;
  const entries = ledger.db.all("entries", task.taskId);
  const end = entries.findLast(
    (e): e is Extract<Entry, { kind: "cursor" }> =>
      e.kind === "cursor" &&
      e.turnId === previous?.turnId &&
      e.cursor.canFork &&
      e.cursor.anchor?.position === "after",
  );
  if (
    !partial &&
    last?.turn.undone &&
    end &&
    previous?.sessionId &&
    turns.slice(0, retained.length).every((r) => !r.turn.undone)
  )
    return { text, sessionId: previous.sessionId, cursor: end.cursor };
  const ids = new Set(retained.map((r) => r.turn.turnId));
  const lines = entries.flatMap((e) =>
    e.kind === "message" && ids.has(e.turnId) && e.role !== "thought"
      ? [`${e.role} ${e.text}`]
      : [],
  );
  return {
    text: partial
      ? [
          "有一轮改动已部分撤回，请先检查当前文件，以磁盘内容为准。",
          ...lines,
          "本次请求",
          text,
        ].join("\n")
      : lines.length
        ? ["以下是保留的对话记录。", ...lines, "本次请求", text].join("\n")
        : text,
  };
}
