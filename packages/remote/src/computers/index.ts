import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type Computer,
  type ComputerRoute,
  ComputerSettings,
  type ComputersApi,
  type HomeKeys,
  parseRemoteInvite,
  type RemoteCall,
  type RemoteReply,
  remoteClient,
  remoteKey,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import { moves, type Source } from "./move.ts";
import { type Link, link, route } from "./route.ts";

type Vault = (
  action:
    | { action: "get" | "delete"; name: string }
    | { action: "put"; name: string; value: string },
) => Promise<{ storage: "encrypted" | "memory"; value?: string }>;
export interface ComputerOptions {
  dataDir: string;
  allowed?: () => boolean;
  source?: Source;
  controller: boolean;
  vault?: Vault;
  setController: (enabled: boolean) => Promise<void>;
  self?: () => Promise<string>;
  open?: (route: ComputerRoute) => Link;
}
interface Peer {
  view: Computer;
  ref: string;
  keys?: HomeKeys;
  index: number;
  connection?: Link;
  client?: ReturnType<typeof remoteClient>;
  connecting?: Promise<ReturnType<typeof remoteClient>>;
  checking?: Promise<Computer>;
  timer?: NodeJS.Timeout;
  cursor?: Extract<RemoteReply, { type: "tasks" }>["cursor"];
  sampled?: number;
  failures: number;
  generation: number;
  expires?: number;
}
function settings(view: Computer) {
  const { name, hostId, icon, routes, pinned, weight, identification } = view;
  return ComputerSettings.parse({ name, hostId, icon, routes, pinned, weight, identification });
}
function fresh(profile: ComputerSettings, ref: string): Peer {
  return {
    view: {
      ...profile,
      status: "offline",
      tasks: [],
      features: [],
      traceId: randomUUID(),
      temporary: true,
    },
    ref,
    index: 0,
    failures: 0,
    generation: 0,
  };
}
function errorCode(error: unknown) {
  return error instanceof ServiceError ? error.code : "offline";
}
function fail(code: string): never {
  throw new ServiceError(code);
}
export function createComputers(options: ComputerOptions) {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(options.dataDir, "computers.sqlite"));
  db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS availability(host TEXT PRIMARY KEY, sampled INTEGER NOT NULL, success REAL NOT NULL, total REAL NOT NULL);
 CREATE TABLE IF NOT EXISTS preferences(auto INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS hosts(id TEXT PRIMARY KEY,settings TEXT NOT NULL,ref TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS awaiting(host TEXT, command TEXT, PRIMARY KEY(host,command));`);
  const peers = new Map<string, Peer>();
  const adding = new Set<string>();
  let closed = false,
    nextController = options.controller;
  const observers = new Set<Parameters<Service<typeof ComputersApi>["subscribe"]>[0]>();
  const changed = () => {
    if (!closed) for (const listener of observers) listener({ type: "changed" });
  };
  const active = (p: Peer, g: number) =>
    !closed && p.generation === g && peers.get(p.view.hostId) === p;
  const get = (hostId: string) => peers.get(hostId) ?? fail("unknown_computer");
  const persist = (p: Peer) => {
    if (!p.view.temporary)
      db.prepare("INSERT OR REPLACE INTO hosts VALUES(?,?,?)").run(
        p.view.hostId,
        JSON.stringify(settings(p.view)),
        p.ref,
      );
  };
  const retiring = new Set<Promise<void>>();
  function disconnect(p: Peer) {
    const old = p.connection;
    p.client = undefined;
    p.connection = undefined;
    p.connecting = undefined;
    if (old) {
      const joined = old.close().catch(() => {});
      retiring.add(joined);
      void joined.then(() => retiring.delete(joined));
    }
  }
  async function unlock(p: Peer) {
    if (p.keys) return p.keys;
    const record = await options.vault?.({ action: "get", name: p.ref }).catch(() => undefined);
    if (!record?.value) fail("locked");
    const [fingerprint, secret] = record.value.split(".");
    if (!fingerprint || !secret || Buffer.from(secret, "base64").length !== 32) fail("locked");
    return { fingerprint, secretKey: Buffer.from(secret, "base64") };
  }
  async function choose(p: Peer, g: number) {
    const keys = await unlock(p);
    if (!active(p, g)) fail("stale");
    p.keys = keys;
    let cause = "offline";
    const { view } = p;
    for (let offset = 0; offset < view.routes.length; offset++) {
      const i = (p.index + offset) % view.routes.length;
      const address = view.routes[i];
      if (!address) continue;
      const channel = (options.open ?? link)(address);
      p.connection = channel;
      const client = remoteClient(channel.send, keys, view.hostId);
      try {
        const hello = await client.hello();
        if (!active(p, g) || p.connection !== channel) fail("stale");
        if (hello.type === "welcome") {
          p.index = i;
          view.via = i;
          view.features = hello.features;
          if (view.status === "pending") {
            view.icon = hello.icon;
            view.name = hello.name;
          }
          p.client = client;
          return client;
        }
        cause = hello.code;
      } catch (error) {
        if (!active(p, g) || p.connection !== channel) fail("stale");
        if (errorCode(error) === "slow_down") fail("slow_down");
      }
      disconnect(p);
    }
    return fail(cause);
  }
  async function connection(p: Peer, g: number) {
    if (!active(p, g)) fail("stale");
    if (p.client) return p.client;
    p.connecting ??= choose(p, g);
    const connecting = p.connecting;
    try {
      return await connecting;
    } finally {
      if (p.connecting === connecting) p.connecting = undefined;
    }
  }
  function retire(p: Peer, status: "revoked" | "denied") {
    p.generation++;
    clearTimeout(p.timer);
    disconnect(p);
    Object.assign(p.view, {
      grant: undefined,
      digits: undefined,
      status,
      tasks: [],
      via: undefined,
      unconfirmed: [],
    });
    p.keys = undefined;
    db.prepare("DELETE FROM awaiting WHERE host=?").run(p.view.hostId);
    db.prepare("DELETE FROM availability WHERE host=?").run(p.view.hostId);
    db.prepare("DELETE FROM hosts WHERE id=?").run(p.view.hostId);
    void options.vault?.({ action: "delete", name: p.ref }).catch(() => {});
    changed();
  }
  async function request(p: Peer, call: RemoteCall, read = false) {
    const g = p.generation;
    if (options.allowed?.() === false) fail("managed_policy");
    const previous = p.client;
    for (let attempt = 0; ; attempt++) {
      const client = await connection(p, g);
      try {
        const reply = await client.request(call);
        if (!active(p, g) || p.client !== client) fail("stale");
        if (reply.type === "error") {
          if (reply.code === "unpaired" || reply.code === "denied" || reply.code === "pair_expired")
            retire(p, p.view.status === "pending" ? "denied" : "revoked");
          if (reply.code === "wrong_host") fail(reply.code);
        }
        return reply;
      } catch (error) {
        if (!active(p, g)) fail("stale");
        if (p.client === client) {
          disconnect(p);
          p.index = (p.index + 1) % p.view.routes.length;
          if (p.view.status === "online") {
            p.view.status = "offline";
            changed();
          }
        }
        if (!read || !previous || attempt > 0) fail(errorCode(error));
      }
    }
  }
  function schedule(p: Peer) {
    if (
      closed ||
      ["revoked", "denied", "locked", "upgrade_host", "upgrade_client", "wrong_host"].includes(
        p.view.status,
      )
    )
      return;
    const delay =
      p.view.status === "pending"
        ? 1050
        : p.failures
          ? Math.min(60000, 1500 * 2 ** Math.min(6, p.failures)) + Math.random() * 1000
          : 3500;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => void check(p).catch(() => {}), delay).unref();
  }
  async function probe(p: Peer, g: number) {
    const v = p.view;
    const before = JSON.stringify([
      v.status,
      v.via,
      v.grant?.revision,
      v.unconfirmed,
      p.cursor?.mark,
    ]);
    try {
      if (p.expires && Date.now() >= p.expires) {
        retire(p, "denied");
        return v;
      }
      const session = await request(p, { type: "session" }, true);
      if (!active(p, g)) return v;
      if (session.type === "error" && session.code === "pending") return v;
      if (session.type !== "session") fail(session.type === "error" ? session.code : "offline");
      if (
        session.grant.kind !== "computer" ||
        (v.grant && v.grant.deviceId !== session.grant.deviceId)
      )
        fail("wrong_host");
      if (session.grant.revision !== v.grant?.revision) {
        p.cursor = undefined;
        v.tasks = [];
      }
      v.grant = session.grant;
      if (p.expires && p.keys) {
        p.expires = undefined;
        v.digits = undefined;
        const saved = await options
          .vault?.({
            action: "put",
            name: p.ref,
            value: `${p.keys.fingerprint}.${Buffer.from(p.keys.secretKey).toString("base64")}`,
          })
          .catch(() => undefined);
        if (!active(p, g)) {
          void options.vault?.({ action: "delete", name: p.ref }).catch(() => {});
          return v;
        }
        v.temporary = saved?.storage !== "encrypted";
        persist(p);
      }
      if (v.grant.permissions.includes("progress")) {
        const list = await request(p, { type: "tasks", cursor: p.cursor }, true);
        if (!active(p, g)) return v;
        if (list.type === "tasks") {
          v.tasks = list.tasks;
          p.cursor = list.cursor;
        } else if (list.type !== "unchanged") fail("offline");
      }
      v.status = "online";
      v.lastSeen = Date.now();
      p.failures = 0;
    } catch (e) {
      if (!active(p, g)) return v;
      disconnect(p);
      p.failures++;
      v.via = undefined;
      const code = errorCode(e);
      v.status =
        code === "locked" ||
        code === "wrong_host" ||
        code === "upgrade_host" ||
        code === "upgrade_client"
          ? code
          : p.expires
            ? "pending"
            : "offline";
    } finally {
      if (active(p, g)) {
        if (
          v.grant &&
          !v.temporary &&
          Date.now() - (p.sampled ?? 0) >= 300000 &&
          ["online", "offline"].includes(v.status)
        ) {
          p.sampled = Date.now();
          const sample = db
            .prepare(`INSERT INTO availability VALUES(?,?,?,1) ON CONFLICT(host) DO UPDATE SET
          success=success*0.95+excluded.success,total=total*0.95+1,sampled=excluded.sampled RETURNING success,total`)
            .get(v.hostId, p.sampled, Number(v.status === "online"));
          if (sample && Number(sample.total) > 4)
            v.reliability = Number(sample.success) / Number(sample.total);
        }
        if (
          before !==
          JSON.stringify([v.status, v.via, v.grant?.revision, v.unconfirmed, p.cursor?.mark])
        )
          changed();
        schedule(p);
      }
    }
    return v;
  }
  function check(p: Peer) {
    if (p.checking) return p.checking;
    if (p.view.status === "revoked" || p.view.status === "denied") return Promise.resolve(p.view);
    clearTimeout(p.timer);
    const work = probe(p, p.generation).finally(() => {
      if (p.checking === work) p.checking = undefined;
    });
    p.checking = work;
    return work;
  }
  function awaiting(p: Peer) {
    p.view.unconfirmed = db
      .prepare("SELECT command FROM awaiting WHERE host=?")
      .all(p.view.hostId)
      .map((row) => String(row.command));
  }
  for (const row of db.prepare("SELECT * FROM hosts").all()) {
    if (options.allowed?.() === false) break;
    const config = ComputerSettings.parse(JSON.parse(String(row.settings)));
    config.routes = config.routes.map(route);
    const p = fresh(config, String(row.ref));
    const sample = db.prepare("SELECT * FROM availability WHERE host=?").get(config.hostId);
    if (sample) {
      p.sampled = Number(sample.sampled);
      if (Number(sample.total) > 4)
        p.view.reliability = Number(sample.success) / Number(sample.total);
    }
    p.view.temporary = false;
    awaiting(p);
    peers.set(config.hostId, p);
    void check(p).catch(() => {});
  }
  async function visit(hostId: string, call: RemoteCall) {
    const p = get(hostId);
    if (p.view.status !== "online") fail("offline");
    const id = "commandId" in call ? call.commandId : undefined;
    if (id && call.type !== "receipt") {
      if (!db.prepare("INSERT OR IGNORE INTO awaiting VALUES (?,?)").run(hostId, id).changes)
        fail("check_receipt");
      awaiting(p);
      changed();
    }
    const reply = await request(
      p,
      call,
      call.type !== "transfer" && call.type !== "preferences" && (!id || call.type === "receipt"),
    );
    if (
      id &&
      db.isOpen &&
      ((reply.type === "receipt" && reply.commandId === id && reply.status !== "unknown") ||
        (reply.type === "error" && call.type !== "receipt"))
    ) {
      db.prepare("DELETE FROM awaiting WHERE host=? AND command=?").run(hostId, id);
      awaiting(p);
      changed();
    }
    if (id && active(p, p.generation)) void check(p).catch(() => {});
    return reply;
  }
  const moving = moves(
    options.source,
    options.dataDir,
    (id) => get(id).view,
    visit,
    (e) => {
      if (!closed) for (const listener of observers) listener(e);
    },
  );
  const service: Service<typeof ComputersApi> = {
    handlers: {
      ...moving.handlers,
      async checked({ hostId, commandId }) {
        const p = get(hostId);
        if (p.view.status !== "online") fail("offline");
        db.prepare("DELETE FROM awaiting WHERE host=? AND command=?").run(hostId, commandId);
        awaiting(p);
        changed();
        return { ok: true };
      },
      async download() {
        return fail("desktop_only");
      },
      async automatic({ enabled }) {
        db.exec("DELETE FROM preferences");
        db.prepare("INSERT INTO preferences VALUES (?)").run(Number(enabled));
        changed();
        return { ok: true };
      },
      async overview() {
        return {
          automatic: db.prepare("SELECT auto FROM preferences").get()?.auto !== 0,
          controller: options.controller,
          nextController,
          computers: [...peers.values()]
            .map((p) => p.view)
            .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
        };
      },
      async controller({ enabled }) {
        await options.setController(enabled);
        nextController = enabled;
        changed();
        return { ok: true };
      },
      async connect({ invite, name, ssh }) {
        if (options.allowed?.() === false) fail("managed_policy");
        let url: URL;
        try {
          url = new URL(invite.trim());
        } catch {
          fail("invalid_invite");
        }
        const token = parseRemoteInvite(url.hash);
        url.hash = "";
        if (!token?.fingerprint) fail("invalid_invite");
        const { hostId, code, fingerprint } = token;
        const address = route({ origin: url.href, ssh });
        if ((await options.self?.()) === hostId) fail("same_computer");
        if (closed || adding.has(hostId) || peers.has(hostId)) fail("already_connected");
        adding.add(hostId);
        const p = fresh(
          { hostId, name, icon: "desktop", routes: [address], pinned: false },
          `computers/${randomUUID()}`,
        );
        p.view.status = "pending";
        peers.set(hostId, p);
        try {
          p.keys = await remoteKey(fingerprint);
          const reply = await request(p, { type: "pair", name, code, kind: "computer" });
          if (reply.type !== "pair") fail(reply.type === "error" ? reply.code : "offline");
          p.view.digits = reply.request.digits;
          p.expires = Date.now() + 300000;
          changed();
          schedule(p);
          return p.view;
        } catch (e) {
          if (peers.get(hostId) === p) peers.delete(hostId);
          disconnect(p);
          fail(errorCode(e));
        } finally {
          adding.delete(hostId);
        }
      },
      async refresh({ hostId }) {
        return check(get(hostId));
      },
      async edit(input) {
        const p = get(input.hostId);
        if (p.expires) fail("pending");
        const routes = input.routes.map(route);
        if (new Set(routes.map((r) => JSON.stringify(r))).size !== routes.length)
          fail("invalid_route");
        p.generation++;
        p.checking = undefined;
        disconnect(p);
        p.index = 0;
        Object.assign(p.view, input, { routes, via: undefined });
        persist(p);
        changed();
        void check(p).catch(() => {});
        return { ok: true };
      },
      async forget({ hostId }) {
        const p = get(hostId);
        let revoked = p.view.status === "revoked" || p.view.status === "denied";
        if (p.view.status === "online") {
          const result = await request(p, { type: "logout", commandId: randomUUID() }).catch(
            () => undefined,
          );
          revoked = result?.type === "receipt" && result.status === "done";
        }
        if (peers.get(hostId) === p && !closed) {
          peers.delete(hostId);
          retire(p, "revoked");
        }
        return { revoked };
      },
      async visit({ hostId, call }) {
        return visit(hostId, call);
      },
    },
    subscribe(fn) {
      observers.add(fn);
      return () => observers.delete(fn);
    },
    async close() {
      closed = true;
      observers.clear();
      for (const p of peers.values()) {
        clearTimeout(p.timer);
        disconnect(p);
      }
      await moving.close();
      await Promise.allSettled([...retiring, ...Array.from(peers.values(), (p) => p.checking)]);
      db.close();
    },
  };
  return { ...service, visit };
}
