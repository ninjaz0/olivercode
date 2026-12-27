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
  abort?: "stopped" | "interrupted";
  done?: Promise<void>;
  settling?: boolean;
}
type ProjectAction = Extract<Command, { type: "inspect" | "login" | "logout" | "refresh_quota" }>;
export interface Runtime {
  agents: ReadonlyMap<string, AgentFactory>;
  snapshots: (root: string) => Promise<Snapshots>;
  limit: number;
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
  async inspect(command: ProjectAction, root: string) {
    const factory = this.factory(command.agentId);
    await this.trusted(root);
    const agent = factory(root, () => {});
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
      const job: Job = { taskId, turnId, workDir };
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
    try {
      await job.agent?.stop();
    } finally {
      await job.done;
    }
  }
  async close() {
    this.closing = true;
    const jobs = [...this.jobs.values()];
    await Promise.allSettled(
      jobs.map((j) => (j.settling ? j.done : this.stop(j.taskId, "interrupted"))),
    );
  }
  private async session(agent: Agent, task: Task) {
    const row = this.ledger.turn(task.taskId, task.turnId);
    const { sessionId, cursor } = row.plan;
    let id: string;
    if (sessionId && cursor) id = await agent.fork(sessionId, cursor);
    else if (sessionId) id = await agent.resume(sessionId);
    else id = await agent.newSession();
    this.db.transaction(() => {
      const current = this.ledger.task(task.taskId);
      current.sessionId = id;
      row.turn.sessionId = id;
      this.ledger.saveTask(current);
      this.ledger.saveTurn(row);
    });
    if (task.modelId) await agent.setModel(task.modelId);
    return row.plan.text;
  }
  private async capture(job: Job, store: Snapshots, side: "before" | "after") {
    const snapshot = await store.take();
    this.db.transaction(() => {
      const row = this.ledger.turn(job.taskId, job.turnId);
      row.turn[side] = snapshot.id;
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
      const agent = this.factory(task.agentId)(root, emit);
      job.agent = agent;
      const initial = await agent.status();
      if (job.abort) return;
      this.db.transaction(() =>
        this.ledger.saveAgent({ status: initial, quota: { kind: "unknown" } }),
      );
      const text = await this.session(agent, task);
      if (job.abort) return;
      const status = await agent.status();
      const quota = await agent.quota();
      if (job.abort) return;
      this.db.transaction(() => {
        this.ledger.saveAgent({ status, quota });
        const current = this.ledger.task(job.taskId);
        current.quota = quota;
        this.ledger.saveTask(current);
      });
      reason = await agent.prompt(text);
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
        await job.agent?.close();
      } catch {
        state = "failed";
        cleanupFailed = true;
        reason = "tree_termination_failed";
      }
      if (store && before && !cleanupFailed) {
        try {
          await this.capture(job, store, "after");
        } catch {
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
  if (task.sessionId || !turns.some((row) => row.turn.undone)) {
    return { text, sessionId: task.sessionId };
  }
  const retained = turns.filter((row) => !row.turn.undone);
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
    text: lines.length ? ["以下是保留的对话记录。", ...lines, "本次请求", text].join("\n") : text,
  };
}
