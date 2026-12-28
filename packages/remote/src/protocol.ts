import { randomUUID } from "node:crypto";
import {
  type Command,
  type EnginePort,
  type Handlers,
  REMOTE_PROTOCOL,
  type Receipt,
  RemoteCall,
  RemoteError,
  type RemoteGrant,
  type RemotePermission,
  type RemoteReceipt,
  RemoteReply,
  RemoteWire,
  remoteFeatures,
  type Task,
  type TerminalApi,
} from "@olivercode/contracts";
import { type Devices, deny, digest, Refusal } from "./devices.ts";
import { clean, project, protectedFile, summary } from "./project.ts";

type Write = Extract<RemoteCall, { turnId: string }>;
type Read = Extract<RemoteCall, { type: "tasks" | "conversation" }>;
export interface Backend {
  engine: EnginePort & { readReceipt(commandId: string): Receipt | undefined };
  terminal?: Pick<Handlers<typeof TerminalApi>, "list" | "replay">;
  beforeFiles: (task: Task, path?: string) => Promise<void>;
  beforeWrite: (task: Task) => Promise<void>;
  version: string;
}
function allowed(grant: RemoteGrant, taskId: string) {
  return !grant.taskIds || grant.taskIds.includes(taskId);
}
function visible(grant: RemoteGrant, task: Task) {
  return !task.sideOf && !task.delegate && allowed(grant, task.taskId);
}
const permissions = {
  tasks: "progress",
  conversation: "details",
  changes: "details",
  diff: "details",
  terminal: "terminal",
  answer: "respond",
  approve: "respond",
  send: "compose",
  create: "compose",
} as const;
function requirePermission(grant: RemoteGrant, permission: RemotePermission) {
  if (
    !grant.permissions.includes(permission) ||
    (permission === "respond" && !grant.permissions.includes("details"))
  )
    deny("forbidden");
}
function receipt(commandId: string, value: Receipt | undefined, taskId: string): RemoteReceipt {
  return {
    type: "receipt",
    commandId,
    taskId,
    status: value?.status ?? "unknown",
    error: value?.error ? "unavailable" : undefined,
  };
}
function decoded(raw: string) {
  try {
    return RemoteCall.parse(JSON.parse(raw));
  } catch {
    return deny("invalid");
  }
}
function current(
  entries: Extract<Awaited<ReturnType<EnginePort["request"]>>, { type: "conversation" }>,
) {
  return [...entries.entries, ...(entries.page?.pinned ?? [])].filter(
    (e, i, all) => all.findIndex((a) => a.entryId === e.entryId) === i,
  );
}

export function protocol(devices: Devices, backend: Backend) {
  const { engine } = backend;
  const epoch = randomUUID();
  const capabilities = remoteFeatures.filter((f) => f !== "terminal" || !!backend.terminal);
  async function tasks(grant: RemoteGrant) {
    const list = await engine.request({ type: "tasks" });
    if (list.type !== "tasks") deny("unavailable");
    return list.tasks.filter((t) => visible(grant, t));
  }
  async function lookup(grant: RemoteGrant, taskId: string) {
    const task = (await tasks(grant)).find((t) => t.taskId === taskId);
    if (!task) deny("forbidden");
    return task;
  }
  async function conversation(grant: RemoteGrant, taskId: string, before?: string) {
    const result = await engine.request({
      type: "conversation",
      taskId,
      page: {
        limit: 60,
        ...(before ? { direction: "before" as const, cursor: before } : {}),
      },
    });
    if (result.type !== "conversation" || !visible(grant, result.task)) deny("forbidden");
    return result;
  }
  async function snapshot(grant: RemoteGrant, call: Read) {
    if (call.type === "tasks") return { type: call.type, tasks: (await tasks(grant)).map(summary) };
    const result = await conversation(grant, call.taskId, call.before);
    const entries = current(result).flatMap((e) => project(e) ?? []);
    return {
      type: call.type,
      entries,
      task: summary(result.task),
      older: result.page?.older ?? false,
      nextBefore: result.page?.older ? result.entries[0]?.entryId : undefined,
    };
  }
  async function sync(grant: RemoteGrant, call: Read, signal: AbortSignal): Promise<RemoteReply> {
    const taskId = call.type === "conversation" ? call.taskId : undefined;
    const hostId = devices.profile.hostId;
    const until = Date.now() + (call.waitMs ?? 0);
    for (;;) {
      signal.throwIfAborted();
      // Subscribe before reading so a commit during the read cannot be lost.
      const { promise, resolve } = Promise.withResolvers<void>();
      const off = engine.subscribe((event) => {
        const id =
          event.type === "task"
            ? event.task.taskId
            : event.type === "entry"
              ? event.entry.taskId
              : event.type === "task_deleted" || event.type === "entries_removed"
                ? event.taskId
                : undefined;
        if (
          id &&
          allowed(grant, id) &&
          (taskId ? taskId === id : event.type === "task" || event.type === "task_deleted")
        )
          resolve();
      });
      try {
        const result = await snapshot(grant, call);
        signal.throwIfAborted();
        const mark = digest(
          JSON.stringify([epoch, grant.deviceId, grant.revision, taskId, result]),
        );
        const cursor = { hostId, taskId, mark };
        if (
          call.cursor?.mark !== mark ||
          call.cursor.hostId !== hostId ||
          call.cursor.taskId !== taskId
        )
          return { ...result, cursor };
        const ms = until - Date.now();
        if (ms <= 0) return { type: "unchanged", cursor };
        const wake = () => resolve();
        const timer = setTimeout(wake, ms);
        signal.addEventListener("abort", wake, { once: true });
        await promise;
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
      } finally {
        off();
      }
    }
  }
  function prior(grant: RemoteGrant, commandId: string, call?: Write): RemoteReceipt | undefined {
    const id = digest(`${grant.deviceId}/${commandId}`);
    const row = devices.db
      .prepare("SELECT * FROM receipts WHERE id=? AND device=?")
      .get(id, grant.deviceId);
    if (!row) return;
    if (call && digest(JSON.stringify(call)) !== row.digest) deny("command_id_reused");
    if (!allowed(grant, String(row.task))) deny("forbidden");
    requirePermission(grant, row.permission as RemotePermission);
    if (row.failed)
      return { type: "receipt", commandId, status: "failed", error: RemoteError.parse(row.failed) };
    return receipt(commandId, engine.readReceipt(id), String(row.task));
  }
  async function write(
    grant: RemoteGrant,
    call: Write,
    task: Task,
    signal: AbortSignal,
  ): Promise<RemoteReply> {
    const { commandId, taskId, turnId } = call;
    const id = digest(`${grant.deviceId}/${commandId}`);
    const old = prior(grant, commandId, call);
    if (old) return old;
    if (task.turnId !== turnId) deny("stale");
    if (task.secret) deny("desktop_only");
    if (call.type === "create" && grant.taskIds) deny("forbidden");
    if (call.type === "send" && task.permission !== "ask") deny("desktop_only");
    await backend.beforeWrite(task);
    signal.throwIfAborted();
    const result = await conversation(grant, taskId);
    if (result.task.secret) deny("desktop_only");
    if (
      result.task.turnId !== turnId ||
      result.task.workDir !== task.workDir ||
      result.task.projectDir !== task.projectDir ||
      result.task.permission !== task.permission
    )
      deny("stale");
    signal.throwIfAborted();
    const duplicate = prior(grant, commandId, call);
    if (duplicate) return duplicate;
    const base = { taskId, commandId: id };
    let cmd: Extract<Command, { type: "send" | "create" | "approve" | "answer" }>;
    if (call.type === "approve" || call.type === "answer") {
      const { requestId } = call;
      const pending = current(result).find(
        (e) =>
          e.turnId === turnId &&
          ((e.kind === "approval" &&
            e.approval.requestId === requestId &&
            e.approval.status === "pending") ||
            (e.kind === "question" &&
              e.question.requestId === requestId &&
              e.question.status === "pending")),
      );
      if (!pending) deny("stale");
      const card = project(pending);
      if (call.type === "approve") {
        if (card?.kind !== "approval" || !card.options.some((o) => o.optionId === call.optionId))
          deny("desktop_only");
        cmd = { ...base, type: "approve", requestId, optionId: call.optionId };
      } else {
        if (
          card?.kind !== "question" ||
          clean(JSON.stringify(call.answer)) !== JSON.stringify(call.answer)
        )
          deny("desktop_only");
        cmd = { ...base, type: "answer", requestId, answer: call.answer };
      }
    } else {
      if (clean(call.text) !== call.text) deny("desktop_only");
      cmd =
        call.type === "create"
          ? {
              type: "create",
              taskId: randomUUID(),
              commandId: id,
              projectDir: task.projectDir,
              agentId: task.agentId,
              text: call.text,
              permission: "ask",
            }
          : { ...base, type: "send", text: call.text };
    }
    // Reserve before dispatch, even across power loss. A missing final result is never a retry.
    devices.db
      .prepare("INSERT INTO receipts(id,device,task,permission,digest) VALUES(?,?,?,?,?)")
      .run(id, grant.deviceId, cmd.taskId, permissions[call.type], digest(JSON.stringify(call)));
    try {
      const reply = await engine.request(cmd);
      if (reply.type !== "receipt") deny("unavailable");
      return receipt(commandId, reply, cmd.taskId);
    } catch {
      signal.throwIfAborted();
      const actual = engine.readReceipt(id);
      if (actual) return receipt(commandId, actual, cmd.taskId);
      devices.db.prepare("UPDATE receipts SET failed=? WHERE id=?").run("unavailable", id);
      return { type: "receipt", commandId, status: "failed", error: "unavailable" };
    }
  }
  async function invoke(
    grant: RemoteGrant,
    call: Exclude<RemoteCall, { type: "pair" | "logout" | "session" }>,
    signal: AbortSignal,
  ): Promise<RemoteReply> {
    if (call.type === "receipt")
      return (
        prior(grant, call.commandId) ?? {
          type: "receipt",
          status: "unknown",
          commandId: call.commandId,
        }
      );
    requirePermission(grant, permissions[call.type]);
    if (call.type === "tasks") return sync(grant, call, signal);
    const task = await lookup(grant, call.taskId);
    signal.throwIfAborted();
    if (call.type === "conversation") return sync(grant, call, signal);
    if ("turnId" in call) return write(grant, call, task, signal);
    await backend.beforeFiles(task, call.type === "diff" ? call.path : undefined);
    signal.throwIfAborted();
    if (call.type === "terminal") {
      if (!backend.terminal) deny("unsupported");
      const { terminals } = await backend.terminal.list({ projectDir: task.workDir });
      const results = [];
      for (const t of terminals) {
        if (
          t.loginAgentId ||
          t.taskId !== task.taskId ||
          t.projectDir !== task.workDir ||
          !t.instance
        )
          continue;
        signal.throwIfAborted();
        const r = await backend.terminal.replay({ terminalId: t.terminalId, instance: t.instance });
        if (r.instance === t.instance)
          results.push({ title: clean(t.title), data: clean(r.data), running: t.running });
      }
      return { type: "terminal", terminals: results };
    }
    const changes = await engine.request({ type: "task_changes", taskId: call.taskId });
    if (changes.type !== "task_changes") deny("unavailable");
    if (call.type === "changes") return { type: "changes", changes: changes.changes };
    const change = changes.changes.find((c) => c.path === call.path);
    if (
      !change ||
      change.binary ||
      protectedFile(change.path) ||
      (change.oldPath && protectedFile(change.oldPath))
    )
      deny("desktop_only");
    signal.throwIfAborted();
    const diff = await engine.request({
      type: "task_diff",
      taskId: call.taskId,
      path: change.path,
    });
    if (
      diff.type !== "task_diff" ||
      diff.change.path !== change.path ||
      diff.change.binary ||
      diff.change.oldPath !== change.oldPath
    )
      deny("stale");
    return {
      type: "diff",
      change: diff.change,
      before: diff.before && clean(diff.before),
      after: diff.after && clean(diff.after),
    };
  }
  return async (input: unknown, controller: AbortController): Promise<RemoteReply> => {
    try {
      const parsed = RemoteWire.safeParse(input);
      if (!parsed.success) deny("invalid");
      const wire = parsed.data;
      if (wire.type === "hello") {
        if (wire.protocol !== REMOTE_PROTOCOL)
          deny(wire.protocol > REMOTE_PROTOCOL ? "upgrade_host" : "upgrade_client");
        return {
          ...devices.challenge(capabilities.filter((f) => wire.features.includes(f))),
          version: backend.version,
        };
      }
      const { fingerprint, features } = devices.authenticate(wire);
      const call = decoded(wire.payload);
      if (call.type === "pair") return { type: "pair", request: devices.pair(fingerprint, call) };
      const grant = devices.access(fingerprint);
      if (call.type === "session") return { type: "session", grant };
      if (call.type === "logout") {
        devices.revoke(grant.deviceId);
        return { type: "receipt", commandId: call.commandId, status: "done" };
      }
      if (!features.includes(call.type === "diff" ? "changes" : call.type)) deny("unsupported");
      devices.track(grant.deviceId, controller);
      const result = await invoke(grant, call, controller.signal);
      controller.signal.throwIfAborted();
      return RemoteReply.parse(result);
    } catch (e) {
      return { type: "error", code: e instanceof Refusal ? e.code : "unavailable" };
    }
  };
}
