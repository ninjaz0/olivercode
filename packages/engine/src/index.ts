import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type AgentFactory, initialStatus } from "@olivercode/agents";
import {
  type Command,
  type EngineEvent,
  type EnginePort,
  type Query,
  type Receipt,
  Request,
  Response,
  type Task,
  type Turn,
} from "@olivercode/contracts";
import { canonical, type Journal, prepareDataDir, Snapshots } from "@olivercode/snapshots";
import { answerEntry, entryBase, Ledger, requireValue } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import { continuation, reasonOf, Scheduler } from "./scheduler.ts";
import { active, transition } from "./state.ts";
import { type Plan, sqlite } from "./store.ts";

export interface EngineOptions {
  dataDir: string;
  gitPath: string;
  agents: ReadonlyMap<string, AgentFactory>;
  concurrency?: number;
  maxFileBytes?: number;
}
export interface Engine extends EnginePort {
  close(): Promise<void>;
}
type Enqueue = Extract<Command, { type: "create" | "send" | "continue" | "fork" }>;
type Restore = Extract<Command, { type: "undo" | "redo" | "recover" }>;

export async function openEngine(options: EngineOptions): Promise<Engine> {
  const limit = options.concurrency ?? 3;
  if (!Number.isInteger(limit) || limit < 1) throw new Error("invalid_concurrency");
  const data = await prepareDataDir(options.dataDir);
  const listeners = new Set<(event: EngineEvent) => void>();
  const db = sqlite(join(data, "engine.sqlite"), (event) => {
    for (const listener of listeners)
      queueMicrotask(() => {
        if (!listeners.has(listener)) return;
        try {
          listener(structuredClone(event));
        } catch {
          listeners.delete(listener);
        }
      });
  });
  const ledger = new Ledger(db);
  const stores = new Map<string, Promise<Snapshots>>();
  function snapshots(root: string) {
    const key = pathKey(root);
    let store = stores.get(key);
    if (!store) {
      store = Snapshots.open({
        root,
        dataDir: join(data, "snapshots"),
        gitPath: options.gitPath,
        maxBytes: options.maxFileBytes,
      });
      stores.set(key, store);
      store.catch(() => stores.delete(key));
    }
    return store;
  }
  const scheduler = new Scheduler(ledger, { agents: options.agents, snapshots, limit });
  let closed = false;
  const requests = new Set<Promise<Response>>();
  const inFlight = new Map<string, { command: Command; promise: Promise<Receipt> }>();

  try {
    ledger.interrupt();
    for (const project of db.all("projects")) {
      if (!project.trusted || !project.recoveryPending) continue;
      try {
        const root = await scheduler.trusted(project.projectDir);
        project.recoveryPending = !!(await (await snapshots(root)).pending());
        db.transaction(() => ledger.saveProject(project));
      } catch {
        /* Keep the lock if the volume is unavailable. */
      }
    }
  } catch (e) {
    db.close();
    throw e;
  }

  async function query(q: Query): Promise<Response> {
    switch (q.type) {
      case "tasks":
        return { type: "tasks", tasks: db.all("tasks") };
      case "conversation":
        return {
          type: q.type,
          task: ledger.task(q.taskId),
          turns: db.all("turns", q.taskId).map((r) => r.turn),
          entries: db.all("entries", q.taskId),
        };
      case "events":
        return { type: "events", events: db.replay(q.after, q.limit ?? 500) };
      case "agents":
        return {
          type: "agents",
          agents: [...options.agents.keys()].map(
            (id) =>
              db.get("agents", id) ?? { status: initialStatus(id), quota: { kind: "unknown" } },
          ),
        };
      case "project":
        return { type: q.type, ...ledger.project(await canonical(q.projectDir)) };
      case "changes":
      case "diff": {
        const task = ledger.task(q.taskId);
        const { turn } = ledger.turn(q.taskId, q.turnId);
        if (!turn.before || !turn.after) throw new Error("snapshots_unavailable");
        const store = await snapshots(await scheduler.trusted(task.workDir));
        if (q.type === "changes")
          return { type: "changes", ...(await store.changes(turn.before, turn.after)) };
        return { type: "diff", ...(await store.diff(turn.before, turn.after, q.path)) };
      }
    }
  }
  function enqueue(c: Enqueue, root?: string) {
    const receipt = db.transaction(() => {
      const old = c.type === "create" ? undefined : ledger.task(c.taskId);
      const id = c.type === "fork" ? c.newTaskId : c.taskId;
      const fresh = c.type === "create" || c.type === "fork";
      if (fresh && db.get("tasks", id)) throw new Error("duplicate_task");
      const projectDir = c.type === "create" ? requireValue(root) : requireValue(old).projectDir;
      const agentId = c.type === "create" ? c.agentId : requireValue(old).agentId;
      const modelId = c.type === "create" ? c.modelId : old?.modelId;
      scheduler.factory(agentId);
      const project = ledger.project(projectDir);
      if (!project.trusted) throw new Error("untrusted_project");
      if (db.all("projects").some((p) => p.recoveryPending && overlaps(p.projectDir, projectDir)))
        throw new Error("recovery_pending");
      const text =
        c.text ??
        (old && !old.sessionId
          ? ledger.turn(old.taskId, old.turnId).plan.text
          : "请从上次中断的地方继续，先检查已完成的工作。");
      let plan: Plan = { commandId: c.commandId, text };
      if (old) {
        if (old.state === "queued" || active(old.state)) throw new Error("invalid_transition");
        if (c.type === "fork") {
          const cursor = db
            .all("entries", old.taskId)
            .findLast((e) => e.kind === "cursor" && e.cursor.cursorId === c.cursorId);
          if (cursor?.kind !== "cursor" || !cursor.cursor.canFork) throw new Error("unsupported");
          plan.cursor = cursor.cursor;
          plan.sessionId = requireValue(ledger.turn(old.taskId, cursor.turnId).turn.sessionId);
        } else {
          if (c.type === "continue" && old.state === "completed")
            throw new Error("invalid_transition");
          transition(old.state, "queued");
          plan = { commandId: c.commandId, ...continuation(ledger, old, text) };
        }
      }
      const now = Date.now(),
        turnId = randomUUID();
      const task: Task = {
        taskId: id,
        turnId,
        projectDir,
        workDir: fresh ? projectDir : requireValue(old).workDir,
        agentId,
        modelId,
        createdAt: fresh ? now : requireValue(old).createdAt,
        updatedAt: now,
        state: "queued",
        quota: { kind: "unknown" },
        sessionId: fresh ? undefined : old?.sessionId,
      };
      const turn: Turn = {
        taskId: id,
        turnId,
        startedAt: now,
        state: "queued",
        skipped: [],
        undone: false,
      };
      ledger.saveTask(task);
      ledger.saveTurn({ turn, plan });
      ledger.saveEntry({ ...entryBase(task), kind: "message", role: "user", text });
      return ledger.receipt(c, "accepted");
    });
    scheduler.schedule();
    return receipt;
  }
  function recordRestore(journal: Journal, direction: "finish" | "rollback") {
    const original = requireValue(db.get("commands", journal.operation)).command;
    if (original.type !== "undo" && original.type !== "redo") throw new Error("invalid_recovery");
    db.transaction(() => {
      const row = ledger.turn(original.taskId, original.turnId);
      row.turn.undone = (original.type === "undo") === (direction === "finish");
      if (original.type === "undo" && direction === "finish") row.undo = journal;
      ledger.saveTurn(row);
      const task = ledger.task(original.taskId);
      const history = db.all("turns", task.taskId);
      task.sessionId = history.some((r) => r.turn.undone)
        ? undefined
        : history.at(-1)?.turn.sessionId;
      ledger.saveTask(task);
      ledger.receipt(original, direction === "finish" ? "done" : "interrupted");
    });
  }
  async function restore(c: Restore) {
    const root =
      c.type === "recover" ? await canonical(c.projectDir) : ledger.task(c.taskId).workDir;
    await scheduler.trusted(root);
    const release = scheduler.reserve(root, c.type === "recover");
    let store: Snapshots | undefined;
    try {
      const project = ledger.project(root);
      db.transaction(() => {
        ledger.receipt(c, "accepted");
        ledger.saveProject({ ...project, recoveryPending: true });
      });
      store = await snapshots(root);
      if (c.type === "recover") {
        await store.recover(c.direction, recordRestore);
        return db.transaction(() => ledger.receipt(c, "done"));
      }
      const row = ledger.turn(c.taskId, c.turnId);
      const { before, after, undone } = row.turn;
      if (!before || !after || undone !== (c.type === "redo")) throw new Error("invalid_restore");
      const backup = c.type === "redo" ? requireValue(row.undo) : undefined;
      const result = await store.restore(backup?.backup ?? before, backup ? before : after, {
        operation: c.commandId,
        paths: backup?.paths,
        overwrite: c.overwrite,
        onApplied: recordRestore,
      });
      if (result.status === "conflict")
        return db.transaction(() => ledger.receipt(c, "conflict", { conflicts: result.conflicts }));
      return requireValue(db.get("commands", c.commandId)).receipt;
    } catch {
      return db.transaction(() => ledger.receipt(c, "failed", { error: "restore_failed" }));
    } finally {
      try {
        const pending = store ? !!(await store.pending()) : true;
        db.transaction(() =>
          ledger.saveProject({ ...ledger.project(root), recoveryPending: pending }),
        );
      } finally {
        release();
      }
    }
  }
  async function execute(c: Command): Promise<Receipt> {
    switch (c.type) {
      case "trust": {
        const projectDir = await canonical(c.projectDir);
        if (overlaps(data, projectDir)) throw new Error("overlapping_data");
        return db.transaction(() => {
          ledger.saveProject({ ...ledger.project(projectDir), trusted: true });
          return ledger.receipt(c, "done");
        });
      }
      case "create":
        return enqueue(c, await canonical(c.projectDir));
      case "send":
      case "continue":
      case "fork":
        return enqueue(c);
      case "undo":
      case "redo":
      case "recover":
        return restore(c);
      case "inspect":
      case "login":
      case "logout":
      case "refresh_quota": {
        const root = await canonical(c.projectDir);
        await scheduler.trusted(root);
        scheduler.factory(c.agentId);
        const release = scheduler.reserve(root);
        try {
          db.transaction(() => ledger.receipt(c, "accepted"));
          await scheduler.inspect(c, root);
          return db.transaction(() => ledger.receipt(c, "done"));
        } catch (e) {
          return db.transaction(() => {
            if (reasonOf(e) === "not_installed")
              ledger.saveAgent({
                status: { ...initialStatus(c.agentId), installed: false },
                quota: { kind: "unknown" },
              });
            return ledger.receipt(c, "failed", { error: reasonOf(e) });
          });
        } finally {
          release();
        }
      }
      case "stop": {
        const task = ledger.task(c.taskId);
        if (task.state === "queued")
          return db.transaction(() => {
            ledger.finish(task, "stopped", "stopped");
            return ledger.receipt(c, "done");
          });
        if (!active(task.state)) throw new Error("invalid_transition");
        db.transaction(() => ledger.receipt(c, "accepted"));
        try {
          await scheduler.stop(c.taskId, "stopped");
        } catch {
          return db.transaction(() => ledger.receipt(c, "failed", { error: "stop_failed" }));
        }
        return db.transaction(() => ledger.receipt(c, "done"));
      }
      case "steer":
      case "approve":
      case "answer": {
        const agent = scheduler.live(c.taskId);
        const task = ledger.task(c.taskId);
        const entry =
          c.type === "steer" ? undefined : answerEntry(db.all("entries", task.taskId), c);
        db.transaction(() => {
          if (entry) {
            ledger.saveEntry(entry);
            ledger.refreshWaiting(task);
          }
          ledger.receipt(c, "accepted");
        });
        try {
          if (c.type === "approve") agent.approve(c.requestId, c.optionId);
          else if (c.type === "answer") agent.answer(c.requestId, c.answer);
          else {
            await agent.steer(c.text);
            db.transaction(() =>
              ledger.saveEntry({
                ...entryBase(task),
                kind: "message",
                role: "steering",
                text: c.text,
              }),
            );
          }
          return db.transaction(() => ledger.receipt(c, "done"));
        } catch (e) {
          return db.transaction(() => ledger.receipt(c, "failed", { error: reasonOf(e) }));
        }
      }
    }
  }
  async function send(input: Request) {
    if (closed) throw new Error("engine_closed");
    const parsed = Request.parse(input);
    // Preserve the wire representation for idempotency after a restart.
    // Optional undefined fields do not survive transport or SQLite JSON.
    const message: Request = JSON.parse(JSON.stringify(parsed));
    if (!("commandId" in message)) return Response.parse(await query(message));
    const id = message.commandId;
    const prior = inFlight.get(id) ?? db.get("commands", id);
    if (prior) {
      if (!isDeepStrictEqual(prior.command, message)) throw new Error("command_id_reused");
      return Response.parse("promise" in prior ? await prior.promise : prior.receipt);
    }
    const promise = execute(message);
    inFlight.set(id, { command: message, promise });
    try {
      return Response.parse(await promise);
    } finally {
      inFlight.delete(id);
    }
  }
  return {
    request(input) {
      const result = send(input);
      requests.add(result);
      const remove = () => requests.delete(result);
      result.then(remove, remove);
      return result;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      await scheduler.close();
      await Promise.allSettled(requests);
      ledger.interrupt();
      listeners.clear();
      db.close();
    },
  };
}
