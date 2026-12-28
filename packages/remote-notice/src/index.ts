import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type RemoteGrant,
  type RemoteRobot,
  RemoteSubscription,
  ServiceError,
  type Task,
} from "@olivercode/contracts";
import { destination, newKey, publicKey, pushPacket } from "./push.ts";

type Vault = (
  request:
    | { action: "put"; name: string; value: string }
    | { action: "delete" | "get"; name: string },
) => Promise<{ storage: "encrypted" | "memory"; value?: string }>;
type Packet = { url: URL; headers: Record<string, string>; body: Buffer<ArrayBuffer> | string };
type Robot = { kind: RemoteRobot; url: string };
export type Delivery = (packet: Packet, signal: AbortSignal) => Promise<number>;
export interface NoticeOptions {
  vault?: Vault;
  deliver?: Delivery;
  allow?: (task: Task) => boolean;
}
const post: Delivery = async ({ url, headers, body }, signal) => {
  const response = await fetch(url, {
    body,
    headers,
    method: "POST",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  await response.body?.cancel();
  return response.status;
};
function robotUrl(config: Robot) {
  const url = URL.parse(config.url);
  const allowed = {
    feishu: ["open.feishu.cn", "open.larksuite.com"],
    dingtalk: ["oapi.dingtalk.com"],
    wecom: ["qyapi.weixin.qq.com"],
    custom: [],
  };
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    (config.kind !== "custom" && !allowed[config.kind].includes(url.hostname))
  )
    throw new ServiceError("invalid_robot");
  return url;
}
function bot(config: Robot, text: string): Packet {
  const content =
    config.kind === "feishu"
      ? { msg_type: "text", content: { text } }
      : config.kind === "custom"
        ? { text }
        : { msgtype: "text", text: { content: text } };
  return {
    url: robotUrl(config),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(content),
  };
}
export function notice(task: Task) {
  if (task.sideOf || task.delegate || task.nothingToReport || task.box !== "active") return;
  if (task.state === "completed" && task.goal?.state !== "active")
    return task.planReady ? "有方案等你看" : "有任务做完了";
  if (
    task.state === "awaiting_approval" ||
    task.state === "awaiting_answer" ||
    task.state === "login_required"
  )
    return "有任务等你处理";
  if (["interrupted", "failed", "quota_exhausted"].includes(task.state)) return "有任务需要查看";
}
const digest = (input: string) => createHash("sha256").update(input).digest("hex");
export function createNotices(db: DatabaseSync, opts: NoticeOptions, devices: () => RemoteGrant[]) {
  const send = opts.deliver ?? post;
  db.exec(`CREATE TABLE IF NOT EXISTS notice_refs (id TEXT PRIMARY KEY, ref TEXT NOT NULL, storage TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_links (id TEXT PRIMARY KEY,device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, task TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_commands (id TEXT PRIMARY KEY,device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,hash TEXT NOT NULL);`);
  const memory = new Map<string, string>();
  const vault: Vault =
    opts.vault ??
    (async (r) => {
      if (r.action === "put") memory.set(r.name, r.value);
      if (r.action === "delete") memory.delete(r.name);
      return { storage: "memory", value: memory.get(r.name) };
    });
  const ref = (id: string) => db.prepare("SELECT * FROM notice_refs WHERE id=?").get(id);
  async function get(id: string) {
    const row = ref(id);
    if (!row) return;
    const load = vault({ action: "get", name: String(row.ref) });
    if (row.storage === "memory") {
      // Volatile entries expire when the desktop process exits.
      const value = await load.then(
        (r) => r.value,
        () => undefined,
      );
      if (!value)
        db.prepare("DELETE FROM notice_refs WHERE id=? AND ref=?").run(id, String(row.ref));
      return value;
    }
    const { value } = await load;
    // An unavailable keychain is temporary. Don't replace its VAPID key or
    // delete encrypted references while the user is locked out.
    if (!value) throw new ServiceError("vault_failed");
    return value;
  }
  async function set(id: string, value?: string, signal?: AbortSignal) {
    const old = ref(id);
    if (value) {
      const name = `remote/${randomUUID()}`;
      const { storage } = await vault({ action: "put", name, value });
      if (signal?.aborted) {
        await vault({ action: "delete", name }).catch(() => {});
        signal.throwIfAborted();
      }
      db.prepare("INSERT OR REPLACE INTO notice_refs VALUES(?,?,?)").run(id, name, storage);
    } else db.prepare("DELETE FROM notice_refs WHERE id=?").run(id);
    if (old) await vault({ action: "delete", name: String(old.ref) }).catch(() => {});
  }
  let key: Promise<string> | undefined;
  async function load() {
    const stored = await get("vapid");
    if (stored) return stored;
    const value = newKey();
    await set("vapid", value);
    return value;
  }
  function keys() {
    key ??= load().catch((e) => {
      key = undefined;
      throw e;
    });
    return key;
  }
  const views = new Map<string, { id: string; until: number }>();
  const viewing = (device: string, id: string) => {
    const view = views.get(device);
    return view?.id === id && view.until > Date.now();
  };
  let failed = false;
  const pending = new Set<Promise<void>>();
  const current = new Map<string, number>();
  const access = (task: string) =>
    devices().filter(
      (g) => g.permissions.includes("progress") && (!g.taskIds || g.taskIds.includes(task)),
    );
  async function publish(task: Task, event: string, signal: AbortSignal) {
    const body = notice(task);
    if (!body || opts.allow?.(task) === false) return;
    const now = Date.now();
    const label = digest(
      JSON.stringify([task.taskId, task.turnId, task.state, task.planReady, task.pending]),
    );
    if (!db.prepare("INSERT OR IGNORE INTO notice_events VALUES(?,?)").run(label, now).changes)
      return;
    db.prepare("DELETE FROM notice_events WHERE at<?").run(now - 7 * 86400000);
    db.prepare("DELETE FROM notice_links WHERE at<?").run(now - 86400000);
    const stale = () => signal.aborted || current.get(task.taskId) !== task.updatedAt;
    const list = access(task.taskId);
    const targets = list.filter((d) => !viewing(d.deviceId, task.taskId) && ref(d.deviceId));
    for (const { deviceId } of targets) {
      try {
        const value = await get(deviceId);
        if (!value) continue;
        const sub = RemoteSubscription.parse(JSON.parse(value));
        const signing = await keys();
        if (
          stale() ||
          !access(task.taskId).some((d) => d.deviceId === deviceId) ||
          viewing(deviceId, task.taskId)
        )
          continue;
        const locator = randomUUID();
        db.prepare("INSERT INTO notice_links VALUES(?,?,?,?)").run(
          locator,
          deviceId,
          task.taskId,
          now,
        );
        const packet = pushPacket(signing, sub, JSON.stringify({ body, locator, event }));
        const status = await send(packet, signal);
        if ((status === 404 || status === 410) && (await get(deviceId)) === value)
          await set(deviceId);
      } catch {
        /* Delivery is best effort. Never repeat a possibly delivered message. */
      }
    }
    const value = await get("group");
    if (!value || stale() || list.some((d) => viewing(d.deviceId, task.taskId))) return;
    try {
      const code = await send(bot(JSON.parse(value), body), signal);
      failed = code < 200 || code >= 300;
    } catch {
      failed = true;
    }
  }
  let queue = Promise.resolve();
  function serial<T>(fn: () => Promise<T>) {
    const result = queue.then(fn);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  return {
    async robot(config: Robot | null) {
      if (config) robotUrl(config);
      await serial(() => set("group", config ? JSON.stringify(config) : undefined));
      failed = false;
    },
    async robotStatus() {
      const value = await get("group");
      return {
        kind: value ? (JSON.parse(value) as Robot).kind : undefined,
        memory: ref("group")?.storage === "memory",
        failed,
      };
    },
    async state(device: string, locator?: string) {
      const link = locator
        ? db
            .prepare("SELECT task FROM notice_links WHERE id=? AND device=? AND at>?")
            .get(locator, device, Date.now() - 86400000)
        : undefined;
      return {
        type: "notice" as const,
        publicKey: publicKey(await keys()),
        enabled: !!(await get(device)),
        taskId: link ? String(link.task) : undefined,
      };
    },
    presence(device: string, id: string | null) {
      if (id) views.set(device, { id, until: Date.now() + 22000 });
      else views.delete(device);
    },
    receipt(device: string, id: string) {
      return db
        .prepare("SELECT hash FROM notice_commands WHERE id=? AND device=?")
        .get(digest(`${device}/${id}`), device)?.hash;
    },
    subscribe(device: string, id: string, sub: RemoteSubscription | null, signal: AbortSignal) {
      if (sub) destination(sub);
      return serial(async () => {
        const hash = digest(JSON.stringify(sub));
        const old = this.receipt(device, id);
        if (old) return old === hash;
        signal.throwIfAborted();
        await set(device, sub ? JSON.stringify(sub) : undefined, signal);
        signal.throwIfAborted();
        db.prepare("INSERT INTO notice_commands VALUES(?,?,?)").run(
          digest(`${device}/${id}`),
          device,
          hash,
        );
        return true;
      });
    },
    forget(device: string) {
      views.delete(device);
      return serial(() => set(device));
    },
    prune() {
      const ids = new Set(devices().map((d) => d.deviceId));
      for (const { id } of db
        .prepare("SELECT id FROM notice_refs WHERE id NOT IN ('vapid','group')")
        .all()) {
        if (!ids.has(String(id))) void this.forget(String(id)).catch(() => {});
      }
    },
    update(task: Task, seq: number, signal: AbortSignal) {
      if (signal.aborted || task.updatedAt < (current.get(task.taskId) ?? 0)) return;
      current.set(task.taskId, task.updatedAt);
      const job = publish(task, digest(`${task.turnId}/${seq}`), signal)
        .catch(() => {})
        .finally(() => pending.delete(job));
      pending.add(job);
      return job;
    },
    async idle() {
      await Promise.allSettled(pending);
      await queue;
      views.clear();
    },
  };
}
