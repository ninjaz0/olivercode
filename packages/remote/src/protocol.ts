import { randomUUID } from "node:crypto";
import {
  type Command,
  type ForgeLink,
  type Handlers,
  limitPermission,
  type NativeEnginePort,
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
import type { createNotices } from "@olivercode/remote-notice";
import { catalog, projectTag, usage } from "./catalog.ts";
import { capacity } from "./computers/capacity.ts";
import { downloads } from "./computers/download.ts";
import { type Incoming, receiver } from "./computers/receive.ts";
import { type Devices, deny, digest, Refusal } from "./devices.ts";
import { type Picture, readProject } from "./files.ts";
import { photos } from "./photos.ts";
import { clean, project, protectedFile, summary } from "./project.ts";

type Write = Extract<RemoteCall, { turnId: string } | { type: "create" }>;
type Read = Extract<RemoteCall, { type: "tasks" | "conversation" }>;
export interface Backend {
  incoming?: Incoming;
  resources?: () => Promise<{ memory: number; available: number; parallel: number }>;
  preferences?: (
    change: Extract<RemoteCall, { type: "preferences" }>["change"],
    signal: AbortSignal,
  ) => Promise<"light" | "dark" | "system">;
  engine: NativeEnginePort & {
    peerCreate?: (
      command: Extract<Command, { type: "create" }>,
      deviceId: string,
      automatic: boolean,
      signal: AbortSignal,
    ) => Promise<Receipt>;
    readReceipt(commandId: string): Receipt | undefined;
  };
  terminal?: Pick<Handlers<typeof TerminalApi>, "list" | "replay">;
  beforeFiles: (task: Task, path?: string) => Promise<void>;
  available?: (dir: string, agentId: string) => boolean;
  review?: (task: Task) => string | undefined;
  reviews?: () => Promise<ForgeLink[]>;
  picture?: Picture;
  notices?: ReturnType<typeof createNotices>;
  beforeWrite: (task: Pick<Task, "workDir" | "projectDir" | "agentId">) => Promise<void>;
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
  search: "details",
  capacity: "compose",
  transfer: "transfer",
  preferences: "preferences",
  download: "download",
  usage: "details",
  projects: "compose",
  stop: "compose",
  set_box: "compose",
  move: "compose",
  upload: "compose",
  files: "details",
  file: "details",
  preview: "details",
  notice: "progress",
  presence: "progress",
  subscription: "progress",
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
    ...(value?.turnId ? { turnId: value.turnId } : {}),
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
  entries: Extract<Awaited<ReturnType<NativeEnginePort["request"]>>, { type: "conversation" }>,
) {
  return [...entries.entries, ...(entries.page?.pinned ?? [])].filter(
    (e, i, all) => all.findIndex((a) => a.entryId === e.entryId) === i,
  );
}

export function protocol(devices: Devices, backend: Backend) {
  const { engine } = backend;
  const library = photos(devices.db);
  const download = downloads();
  const transfer = backend.incoming && receiver(devices, backend.incoming);
  const thumbnails = new Map<string, string>();
  async function shrink(data: string, signal: AbortSignal) {
    if (!backend.picture || data.length > Math.ceil((16 * 1024 * 1024) / 3) * 4) return;
    const key = digest(data);
    const old = thumbnails.get(key);
    if (old) return old;
    const small = await backend
      .picture({ bytes: Buffer.from(data, "base64") }, signal)
      .catch(() => undefined);
    signal.throwIfAborted();
    if (small && small.length <= 512 * 1024) {
      // Keep a bounded set of derived pictures only while the host is enabled.
      if (thumbnails.size >= 8) thumbnails.delete(thumbnails.keys().next().value ?? "");
      thumbnails.set(key, small);
    }
    return small;
  }
  function view(task: Task, grant: RemoteGrant) {
    const tag = projectTag(task.projectDir);
    const result = summary(task);
    if (!grant.permissions.includes("details")) delete result.pending;
    else result.reviewUrl = backend.review?.(task);
    return {
      ...result,
      projectId: tag.projectId,
      projectName: tag.name,
      source: { hostId: devices.profile.hostId, name: devices.profile.name },
    };
  }
  const epoch = randomUUID();
  const capabilities = remoteFeatures.filter(
    (f) =>
      (f !== "preferences" || !!backend.preferences) &&
      (f !== "transfer" || !!transfer) &&
      (f !== "capacity" || !!engine.peerCreate) &&
      (f !== "terminal" || !!backend.terminal) &&
      (f !== "preview" || !!backend.picture) &&
      (f !== "reviews" || !!backend.reviews) &&
      (backend.notices || !["notice", "subscription", "presence"].includes(f)),
  );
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
  async function snapshot(grant: RemoteGrant, call: Read, signal: AbortSignal) {
    if (call.type === "tasks") {
      const list = (await tasks(grant)).map((t) => view(t, grant));
      if (list.some((task) => task.groupId)) {
        const result = await engine.request({ type: "groups" });
        if (result.type === "groups") {
          const names = new Map(result.groups.map((g) => [g.groupId, clean(g.name)]));
          for (const task of list) if (task.groupId) task.groupName = names.get(task.groupId);
        }
      }
      // The desktop's link store is local. Never trigger a forge request or
      // expose the selected account, private remote, or unrelated tasks.
      if (backend.reviews && grant.permissions.includes("details")) {
        const visible = new Map(list.map((task) => [task.taskId, task]));
        for (const link of await backend.reviews().catch(() => [])) {
          const task = visible.get(link.taskId);
          if (!task) continue;
          task.reviews ??= [];
          task.reviews.push({
            repo: clean(link.repo.name),
            number: link.number,
            title: link.title && clean(link.title),
            state: link.state,
            checks: link.checks,
          });
        }
      }
      return { type: call.type, tasks: list };
    }
    const result = await conversation(grant, call.taskId, call.before);
    const entries = current(result).flatMap((e) => project(e) ?? []);
    for (const entry of entries) {
      if (entry.kind !== "message" || !entry.pictures?.length) continue;
      const images = [];
      for (const picture of entry.pictures) {
        signal.throwIfAborted();
        if (picture.data.length <= 256 * 1024) images.push(picture);
        else {
          const data = await shrink(picture.data, signal);
          if (data) images.push({ id: picture.id, mimeType: "image/jpeg" as const, data });
          else entry.missingPictures = true;
        }
      }
      entry.pictures = images;
    }
    return {
      type: call.type,
      entries,
      task: view(result.task, grant),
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
        const result = await snapshot(grant, call, signal);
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
  async function command(
    grant: RemoteGrant,
    call: Exclude<Write, { type: "move" }>,
    signal: AbortSignal,
    id: string,
  ): Promise<Extract<Command, { taskId: string }>> {
    const { taskId, turnId } = call;
    if (call.type === "create" && grant.taskIds) deny("forbidden");
    if (
      call.type === "create" &&
      (call.copy || call.match) &&
      (grant.kind !== "computer" || !call.projectId || !engine.peerCreate)
    )
      deny("forbidden");
    if (
      call.type === "create" &&
      grant.kind === "computer" &&
      call.permission &&
      call.permission !== "ask"
    )
      deny("forbidden");
    if (call.type === "create" && call.projectId && call.agentId) {
      const { agentId, permission = "ask" } = call;
      const target = (await catalog(engine, backend.available)).get(call.projectId);
      const agent = target?.view.agents.find((a) => a.agentId === agentId);
      if (
        !agent ||
        !target ||
        (permission === "auto" && !agent.auto) ||
        limitPermission(permission, grant.ceiling ?? "ask") !== permission
      )
        deny("forbidden");
      if (call.match) {
        const state = await capacity(backend, call.projectId, agentId, signal);
        if (state.issue || call.match !== state.version) deny("stale");
      }
      await backend.beforeWrite({ agentId, projectDir: target.dir, workDir: target.dir });
      signal.throwIfAborted();
      if (backend.available?.(target.dir, agentId) === false) deny("stale");
      return {
        type: "create",
        commandId: id,
        taskId: randomUUID(),
        projectDir: target.dir,
        copy: call.copy ? {} : undefined,
        agentId,
        permission,
        text: call.text,
        attachments: library.read(grant.deviceId, call.images),
      };
    }
    if (!taskId || !turnId) deny("invalid");
    const task = await lookup(grant, taskId);
    signal.throwIfAborted();
    if (task.turnId !== turnId) deny("stale");
    const base = { taskId, commandId: id };
    if (call.type === "stop") return { ...base, type: "stop" };
    if (call.type === "set_box") {
      if (
        task.box === "archived" ||
        (call.box === "snoozed" && (!call.wakeAt || call.wakeAt <= Date.now()))
      )
        deny("stale");
      if (call.expectedRevision !== task.sidebarRevision) deny("stale");
      return {
        ...base,
        type: "set_box",
        box: call.box,
        wakeAt: call.box === "snoozed" ? call.wakeAt : undefined,
        expectedRevision: task.sidebarRevision,
      };
    }
    if (task.secret || task.state === "login_required") deny("desktop_only");
    await backend.beforeWrite(task);
    signal.throwIfAborted();
    const result = await conversation(grant, taskId);
    if (result.task.secret || result.task.state === "login_required") deny("desktop_only");
    if (
      result.task.turnId !== turnId ||
      result.task.workDir !== task.workDir ||
      result.task.projectDir !== task.projectDir ||
      result.task.permission !== task.permission
    )
      deny("stale");
    signal.throwIfAborted();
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
        return { ...base, type: "approve", requestId, optionId: call.optionId };
      }
      if (card?.kind !== "question") deny("desktop_only");
      return { ...base, type: "answer", requestId, answer: call.answer };
    }
    const attachments = library.read(grant.deviceId, call.images);
    if (call.type === "create") {
      if (call.permission && call.permission !== "ask") deny("forbidden");
      return {
        type: "create",
        taskId: randomUUID(),
        commandId: id,
        projectDir: task.projectDir,
        agentId: task.agentId,
        text: call.text,
        permission: "ask",
        attachments,
      };
    }
    if (
      grant.kind === "computer" &&
      limitPermission(result.task.permission, grant.ceiling ?? "ask") !== result.task.permission
    )
      deny("forbidden");
    if (call.expectedPermission && call.expectedPermission !== result.task.permission)
      deny("stale");
    if (call.when === "next_turn")
      return {
        ...base,
        type: "enqueue",
        queueId: id,
        targetTurnId: turnId,
        when: "next_turn",
        text: call.text,
        attachments,
      };
    return {
      ...base,
      type: call.when === "steer" ? "steer" : "send",
      text: call.text,
      attachments,
    };
  }
  async function write(grant: RemoteGrant, call: Write, signal: AbortSignal): Promise<RemoteReply> {
    const { commandId } = call;
    const id = digest(`${grant.deviceId}/${commandId}`);
    if (backend.notices?.receipt(grant.deviceId, commandId)) deny("command_id_reused");
    const old = prior(grant, commandId, call);
    if (old) return old;
    async function prepare() {
      if (call.type !== "move") {
        const cmd = await command(grant, call, signal, id);
        return { cmd, taskId: cmd.taskId };
      }
      if (grant.taskIds) deny("forbidden");
      const list = await tasks(grant);
      const task = list.find((t) => t.taskId === call.taskId);
      const anchor = list.find((t) => t.taskId === call.anchor);
      if (!task || !anchor || anchor.groupId !== task.groupId || task.turnId !== call.turnId)
        deny("stale");
      return {
        cmd: {
          type: "move_tasks" as const,
          commandId: id,
          taskIds: [task.taskId],
          groupId: task.groupId ?? null,
          anchor: { id: anchor.taskId, side: call.side },
        },
        taskId: task.taskId,
      };
    }
    const { cmd, taskId } = await prepare();
    signal.throwIfAborted();
    const duplicate = prior(grant, commandId, call);
    if (duplicate) return duplicate;
    // Reserve before dispatch, even across power loss. A missing final result is never a retry.
    devices.db
      .prepare("INSERT INTO receipts(id,device,task,permission,digest) VALUES(?,?,?,?,?)")
      .run(id, grant.deviceId, taskId, permissions[call.type], digest(JSON.stringify(call)));
    try {
      const reply =
        cmd.type === "create" && grant.kind === "computer"
          ? await (engine.peerCreate ?? (() => deny("unsupported")))(
              cmd,
              grant.deviceId,
              call.type === "create" && !!call.match,
              signal,
            )
          : await engine.request(cmd);
      if (reply.type !== "receipt") deny("unavailable");
      if ("images" in call && (reply.status === "accepted" || reply.status === "done"))
        library.remove(grant.deviceId, call.images);
      return receipt(commandId, reply, taskId);
    } catch {
      signal.throwIfAborted();
      const actual = engine.readReceipt(id);
      if (actual) return receipt(commandId, actual, taskId);
      devices.db.prepare("UPDATE receipts SET failed=? WHERE id=?").run("unavailable", id);
      return { type: "receipt", commandId, status: "failed", error: "unavailable" };
    }
  }
  async function invoke(
    grant: RemoteGrant,
    call: Exclude<RemoteCall, { type: "pair" | "logout" | "session" }>,
    signal: AbortSignal,
  ): Promise<RemoteReply> {
    const notifications = backend.notices;
    if (call.type === "receipt" && notifications?.receipt(grant.deviceId, call.commandId))
      return { type: "receipt", commandId: call.commandId, status: "done" };
    if (call.type === "receipt")
      return (
        prior(grant, call.commandId) ?? {
          type: "receipt",
          status: "unknown",
          received: false,
          commandId: call.commandId,
        }
      );
    requirePermission(grant, permissions[call.type]);
    if (call.type === "preferences") {
      if (grant.kind !== "computer" || grant.taskIds || !backend.preferences) deny("forbidden");
      signal.throwIfAborted();
      return { type: "preferences", theme: await backend.preferences(call.change, signal) };
    }
    if (call.type === "transfer") {
      if (!transfer || grant.kind !== "computer" || grant.taskIds) deny("forbidden");
      requirePermission(grant, "compose");
      requirePermission(grant, "progress");
      return transfer(grant.deviceId, call.step, signal);
    }
    if (call.type === "tasks") return sync(grant, call, signal);
    if (call.type === "capacity") {
      if (grant.kind !== "computer" || grant.taskIds) deny("forbidden");
      return capacity(backend, call.projectId, call.agentId, signal);
    }
    if (call.type === "search") {
      requirePermission(grant, "progress");
      const visibleIds = new Set((await tasks(grant)).map((t) => t.taskId));
      const result = await engine.request({ type: "search", text: call.text, limit: 200 });
      if (result.type !== "search") deny("unavailable");
      return {
        type: "search",
        taskIds: [
          ...new Set(result.hits.filter((h) => visibleIds.has(h.taskId)).map((h) => h.taskId)),
        ],
      };
    }
    if (call.type === "projects") {
      if (grant.taskIds) deny("forbidden");
      return {
        type: "projects",
        projects: [...(await catalog(engine, backend.available)).values()].map((p) => p.view),
      };
    }
    if (call.type === "usage") {
      if (grant.taskIds) deny("forbidden");
      return usage(engine);
    }
    if (call.type === "upload") return library.upload(grant.deviceId, call);
    if (call.type === "notice" || call.type === "presence" || call.type === "subscription") {
      if (!notifications) deny("unsupported");
      if (call.type === "notice") {
        const result = await notifications.state(grant.deviceId, call.locator);
        if (result.taskId && !allowed(grant, result.taskId)) deny("forbidden");
        return result;
      }
      if (call.type === "presence") {
        if (call.taskId) await lookup(grant, call.taskId);
        signal.throwIfAborted();
        notifications.presence(grant.deviceId, call.taskId);
        return { type: "presence" };
      }
      if (
        prior(grant, call.commandId) ||
        !(await notifications.subscribe(grant.deviceId, call.commandId, call.subscription, signal))
      )
        deny("command_id_reused");
      return { type: "receipt", commandId: call.commandId, status: "done" };
    }
    if ("commandId" in call) return write(grant, call, signal);
    const task = await lookup(grant, call.taskId);
    signal.throwIfAborted();
    if (call.type === "conversation") return sync(grant, call, signal);

    await backend.beforeFiles(task, call.type === "diff" ? call.path : undefined);
    signal.throwIfAborted();
    if (call.type === "file" || call.type === "files")
      return readProject(task.workDir, call, signal, backend.picture);
    if (call.type === "download") {
      if (grant.kind !== "computer" || task.secret || task.state === "login_required")
        deny("forbidden");
      requirePermission(grant, "details");
      return download(grant.deviceId, task.workDir, call, signal);
    }
    if (call.type === "preview") {
      if (grant.kind === "computer" && !grant.screens?.includes(task.taskId)) deny("forbidden");
      if (!backend.picture || task.secret || task.state === "login_required") deny("desktop_only");
      return {
        type: "preview",
        data: await backend.picture({ taskId: task.taskId, turnId: task.turnId }, signal),
      };
    }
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
        await backend.notices?.forget(grant.deviceId);
        return { type: "receipt", commandId: call.commandId, status: "done" };
      }
      if (!features.includes(call.type === "diff" ? "changes" : call.type)) deny("unsupported");
      if (
        ("images" in call && call.images?.length && !features.includes("upload")) ||
        (call.type === "send" && call.when && !features.includes("queue")) ||
        (call.type === "create" && call.projectId && !features.includes("projects"))
      )
        deny("unsupported");
      devices.track(grant.deviceId, controller);
      const result = await invoke(grant, call, controller.signal);
      controller.signal.throwIfAborted();
      return RemoteReply.parse(result);
    } catch (e) {
      return { type: "error", code: e instanceof Refusal ? e.code : "unavailable" };
    }
  };
}
