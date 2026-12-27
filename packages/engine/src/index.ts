import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type AgentFactory, checkSettings, initialStatus } from "@olivercode/agents";
import {
  type Command,
  type EngineEvent,
  type EnginePort,
  type Query,
  type Receipt,
  Request,
  Response,
  Task,
  Turn,
} from "@olivercode/contracts";
import { canonical, type Journal, prepareDataDir, Snapshots } from "@olivercode/snapshots";
import { answerEntry, entryBase, Ledger, requireValue } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import { continuation, reasonOf, Scheduler } from "./scheduler.ts";
import { active, transition } from "./state.ts";
import { digest, firstSentence, type Plan, sqlite } from "./store.ts";

export interface EngineOptions {
  dataDir: string;
  gitPath: string;
  agents: ReadonlyMap<string, AgentFactory>;
  concurrency?: number;
  maxFileBytes?: number;
  probeConcurrency?: number;
  idleTimeoutMs?: number;
  eventLimit?: number;
  snapshotRetentionDays?: number;
}
export interface Engine extends EnginePort {
  close(): Promise<void>;
}
type Enqueue = Extract<Command, { type: "create" | "send" | "continue" | "fork" }>;
type Restore = Extract<Command, { type: "undo" | "redo" | "recover" }>;

export async function openEngine(options: EngineOptions): Promise<Engine> {
  const limit = options.concurrency ?? 3;
  const probeLimit = options.probeConcurrency ?? 2;
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;
  const eventLimit = options.eventLimit ?? 10000;
  const retention = options.snapshotRetentionDays ?? 30;
  if (
    !Number.isSafeInteger(probeLimit) ||
    probeLimit < 1 ||
    !Number.isSafeInteger(eventLimit) ||
    eventLimit < 1 ||
    !Number.isSafeInteger(idleTimeoutMs) ||
    idleTimeoutMs < 0 ||
    idleTimeoutMs > 2147483647 ||
    !Number.isFinite(retention) ||
    retention < 0
  )
    throw new Error("invalid_engine_options");
  if (!Number.isInteger(limit) || limit < 1) throw new Error("invalid_concurrency");
  const data = await prepareDataDir(options.dataDir);
  const listeners = new Set<(event: EngineEvent) => void>();
  const db = sqlite(
    join(data, "engine.sqlite"),
    (event) => {
      for (const listener of listeners)
        queueMicrotask(() => {
          if (!listeners.has(listener)) return;
          try {
            listener(structuredClone(event));
          } catch {
            listeners.delete(listener);
          }
        });
    },
    eventLimit,
  );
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
  const scheduler = new Scheduler(ledger, {
    agents: options.agents,
    snapshots,
    limit,
    data,
    probeLimit,
    idleTimeoutMs,
  });
  let closed = false;
  const requests = new Set<Promise<Response>>();
  const inFlight = new Map<string, { command: Command; promise: Promise<Receipt> }>();

  function references(taskId?: string) {
    const keep = new Set<string>();
    for (const row of db.all("turns", taskId)) {
      if (row.turn.before) keep.add(row.turn.before);
      if (row.turn.after) keep.add(row.turn.after);
      for (const undo of row.undoStack ?? []) {
        keep.add(undo.target);
        keep.add(undo.backup);
      }
    }
    return keep;
  }
  // Called under the project reservation. A DB commit survives unplugged
  // storage, failed Git cleanup and shutdown before the first cleanup attempt.
  async function cleanupStore(root: string, before: number) {
    const key = pathKey(root);
    const released = new Set(db.get("snapshotReleases", key));
    // GC may remove refs before failing to prune a locked file. Never reuse
    // a cached manifest from a partially completed cleanup.
    try {
      const removed = await Snapshots.cleanupStored(
        { root, dataDir: join(data, "snapshots"), gitPath: options.gitPath },
        references(),
        before,
        released,
      );
      if (removed.length) stores.delete(key);
    } catch (error) {
      stores.delete(key);
      throw error;
    }
    if (released.size) db.transaction(() => db.put("snapshotReleases", key, []));
  }
  async function cleanup(startup = false) {
    let failed = false;
    for (const project of db.all("projects")) {
      if (!project.trusted || project.recoveryPending) continue;
      let release: (() => void) | undefined;
      try {
        release = scheduler.reserve(project.projectDir);
        await cleanupStore(project.projectDir, Date.now() - retention * 86400000);
      } catch {
        // Keep the release list on failure, and still reclaim unrelated projects.
        failed = true;
      } finally {
        release?.();
      }
    }
    if (failed && !startup) throw new Error("cleanup_failed");
  }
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
    for (const { turn } of db.all("turns")) {
      if (turn.state !== "interrupted" || !turn.before || turn.after) continue;
      try {
        const root = await scheduler.trusted(ledger.task(turn.taskId).workDir);
        const store = await snapshots(root);
        if (!(await store.pending()))
          await scheduler.capture(
            { ...turn, controller: new AbortController() },
            store,
            "recovery",
          );
      } catch {
        // Preserve the missing after snapshot and retry when the drive is available.
      }
    }
    await cleanup(true);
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
          queue: [],
        };
      case "events": {
        const { firstSeq, latestSeq } = db.eventRange();
        const resetRequired = q.after < firstSeq - 1 || q.after > latestSeq;
        return {
          type: "events",
          latestSeq,
          resetRequired,
          events: resetRequired ? [] : db.replay(q.after, q.limit ?? 500),
        };
      }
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
      case "undo_preview":
      case "changes":
      case "diff": {
        const task = ledger.task(q.taskId);
        const { turn } = ledger.turn(q.taskId, q.turnId);
        if (!turn.before || !turn.after) throw new Error("snapshots_unavailable");
        const store = await snapshots(await scheduler.trusted(task.workDir));
        if (q.type === "undo_preview") {
          const files = await store.preview(turn.before, turn.after, turn.undonePaths);
          return {
            type: "undo_preview",
            files: turn.undone
              ? files.map((f) => ({
                  ...f,
                  undone: true,
                  canUndo: false,
                  reason: "already_undone" as const,
                }))
              : files,
            requiresConfirmation: turn.mayIncludeUserChanges,
          };
        }
        if (q.type === "changes")
          return { type: "changes", ...(await store.changes(turn.before, turn.after)) };
        return { type: "diff", ...(await store.diff(turn.before, turn.after, q.path)) };
      }
      default:
        throw new Error("not_implemented");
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
      const prior = old && ledger.turn(old.taskId, old.turnId);
      // Only retry the original message when no session was ever established.
      // An undo also clears task.sessionId, but must never replay discarded work.
      const retry =
        c.type === "continue" &&
        !c.text &&
        prior &&
        !prior.turn.sessionId &&
        !prior.turn.undone &&
        !prior.turn.undonePaths.length
          ? prior.plan
          : undefined;
      const text = c.text ?? retry?.text ?? "请从上次中断的地方继续，先检查已完成的工作。";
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
      plan.attachments = "attachments" in c ? c.attachments : retry?.attachments;
      if (
        !fresh &&
        old &&
        !old.sessionId &&
        db
          .all("turns", id)
          .some((r) => r.turn.undone || r.turn.undonePaths.length || r.plan.rebuilt)
      )
        plan.rebuilt = true;
      const settings = { ...old?.settings, ...("settings" in c ? c.settings : undefined) };
      const title =
        c.type === "create" && c.title ? c.title.trim() : fresh ? firstSentence(text) : old?.title;
      const now = Date.now(),
        turnId = randomUUID();
      const task = Task.parse({
        title,
        settings,
        pinned: fresh ? false : old?.pinned,
        configOptions: old?.configOptions,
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
      });
      const turn = Turn.parse({
        taskId: id,
        turnId,
        startedAt: now,
        state: "queued",
        skipped: [],
        undone: false,
      });
      ledger.saveTask(task);
      ledger.saveTurn({ turn, plan });
      ledger.saveEntry({
        ...entryBase(task),
        kind: "message",
        role: "user",
        text,
        attachments: plan.attachments,
      });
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
      row.undoStack ??= [];
      const stack = row.undoStack;
      // A shutdown between the SQLite commit and removal of the file journal
      // must not push/pop twice, even when recovery chooses rollback instead.
      if (direction === "finish" && row.lastApplied?.id !== journal.id) {
        const previous = original.type === "redo" ? stack.pop() : undefined;
        if (original.type === "undo") stack.push(journal);
        row.lastApplied = { id: journal.id, previous };
      } else if (direction === "rollback" && row.lastApplied?.id === journal.id) {
        if (original.type === "undo") stack.pop();
        else stack.push(requireValue(row.lastApplied.previous));
        row.lastApplied = undefined;
      }
      row.turn.undonePaths = [...new Set(stack.flatMap((j) => j.selection ?? j.paths))];
      row.turn.canRedo = stack.length > 0;
      row.turn.undone = stack.length > 0 && row.turn.undonePaths.length >= (stack[0]?.total ?? 0);
      ledger.saveTurn(row);
      const task = ledger.task(original.taskId);
      const history = db.all("turns", task.taskId);
      task.sessionId = history.some(
        (r) => r.turn.undone || r.turn.undonePaths.length || r.plan.rebuilt,
      )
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
      await scheduler.discardProject(root);
      store = await snapshots(root);
      if (c.type === "recover") {
        await store.recover(c.direction, recordRestore);
        return db.transaction(() => ledger.receipt(c, "done"));
      }
      const row = ledger.turn(c.taskId, c.turnId);
      const { before, after, undone, undonePaths, mayIncludeUserChanges } = row.turn;
      if (!before || !after || (c.type === "undo" && undone)) throw new Error("invalid_restore");
      if (c.type === "undo" && mayIncludeUserChanges && c.confirmMixedChanges !== true)
        return db.transaction(() =>
          ledger.receipt(c, "failed", { error: "mixed_changes_confirmation_required" }),
        );
      const backup = c.type === "redo" ? requireValue(row.undoStack?.at(-1)) : undefined;
      let selection: string[] | undefined;
      if (c.type === "undo") {
        const remaining = new Set((await store.changes(before, after)).changes.map((c) => c.path));
        for (const path of undonePaths) remaining.delete(path);
        if (c.paths?.some((p) => !remaining.has(p)))
          return db.transaction(() => ledger.receipt(c, "failed", { error: "invalid_selection" }));
        selection = c.paths ?? [...remaining];
      }
      const result = await store.restore(backup?.backup ?? before, backup ? before : after, {
        operation: c.commandId,
        paths: backup?.paths,
        selection,
        progress: ledger.progress(c.taskId, c.turnId),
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
        // Until these work, refuse instead of quietly ignoring what the user asked for.
        if (c.seedId || c.groupId || (c.permission && c.permission !== "ask"))
          throw new Error("not_implemented");
        return enqueue(c, await canonical(c.projectDir));
      case "send":
      case "continue":
      case "fork":
        return enqueue(c);
      case "undo":
      case "redo":
      case "recover":
        return restore(c);
      case "rename":
      case "pin":
      case "mark_read": {
        const task = ledger.task(c.taskId);
        if (c.type === "rename") task.title = c.title.trim();
        if (c.type === "pin") task.pinned = c.pinned;
        if (c.type === "mark_read") task.unread = c.unread;
        return db.transaction(() => {
          ledger.saveTask(task);
          return ledger.receipt(c, "done");
        });
      }
      case "delete": {
        const task = ledger.task(c.taskId);
        if (active(task.state) || task.state === "queued") throw new Error("task_busy");
        const release = scheduler.reserve(task.workDir);
        try {
          const key = pathKey(task.workDir);
          const done = db.transaction(() => {
            const ids = new Set(db.get("snapshotReleases", key));
            for (const id of references(task.taskId)) ids.add(id);
            db.put("snapshotReleases", key, [...ids]);
            db.deleteTask(c.taskId);
            return ledger.receipt(c, "done");
          });
          try {
            await scheduler.discardProject(task.workDir);
            await scheduler.trusted(task.workDir);
            await cleanupStore(task.workDir, 0);
          } catch {
            // Deletion already committed. Startup or cleanup can reclaim these
            // IDs using only the private Git store, even if the project is gone.
          }
          return done;
        } finally {
          release();
        }
      }
      case "cleanup": {
        db.transaction(() => ledger.receipt(c, "accepted"));
        try {
          await cleanup();
          return db.transaction(() => ledger.receipt(c, "done"));
        } catch {
          return db.transaction(() => ledger.receipt(c, "failed", { error: "cleanup_failed" }));
        }
      }
      case "set_config": {
        const task = ledger.task(c.taskId);
        db.transaction(() => ledger.receipt(c, "accepted"));
        try {
          checkSettings(task.configOptions, c.settings);
          if (active(task.state)) await scheduler.live(task.taskId).setConfig(c.settings);
          const current = ledger.task(c.taskId);
          current.settings = { ...current.settings, ...c.settings };
          return db.transaction(() => {
            ledger.saveTask(current);
            return ledger.receipt(c, "done");
          });
        } catch (e) {
          return db.transaction(() => ledger.receipt(c, "failed", { error: reasonOf(e) }));
        }
      }
      case "inspect":
      case "login":
      case "logout":
      case "refresh_quota": {
        const root = c.projectDir ? await canonical(c.projectDir) : undefined;
        if (root) await scheduler.trusted(root);
        scheduler.factory(c.agentId);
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
            await agent.steer(c.text, c.attachments);
            db.transaction(() =>
              ledger.saveEntry({
                ...entryBase(task),
                kind: "message",
                role: "steering",
                text: c.text,
                attachments: c.attachments,
              }),
            );
          }
          return db.transaction(() => ledger.receipt(c, "done"));
        } catch (e) {
          return db.transaction(() => ledger.receipt(c, "failed", { error: reasonOf(e) }));
        }
      }
      default:
        throw new Error("not_implemented");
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
    const retired = db.get("retired", id);
    if (retired) {
      if (retired.digest !== digest(message)) throw new Error("command_id_reused");
      return Response.parse(retired.receipt);
    }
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
