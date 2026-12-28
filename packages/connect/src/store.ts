import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConnectApi,
  ConnectDraft,
  type ConnectPreview,
  type ConnectServer,
  type Handlers,
  ServiceError,
} from "@olivercode/contracts";
import { z } from "zod";
import type { Vault } from "../../setup/src/secrets.ts";
import { readRegular } from "../../tools/src/bundle.ts";
import { atomicFile } from "../../tools/src/storage.ts";
import { type CatalogItem, openClient } from "./client.ts";
import { checkDraft, fail, type Machine, resolveProgram, valuesFor } from "./config.ts";
import { provider } from "./provider.ts";

const api = ConnectApi.methods;
const ref = z.strictObject({ id: z.uuid(), storage: z.enum(["memory", "encrypted"]) });
const server = z.strictObject({
  serverId: z.uuid(),
  version: z.uuid(),
  draft: ConnectDraft,
  stamp: z.string().optional(),
  values: ref.optional(),
  provider: provider.optional(),
  registration: ref.optional(),
  needsClient: z.boolean().optional(),
  auth: ref.extend({ expiresAt: z.int().optional() }).optional(),
  revision: z.uuid(),
  changed: z.boolean(),
  skipped: z.int().nonnegative().optional(),
  catalog: z
    .array(api.probe.output.shape.tools.element.extend({ revision: z.string() }))
    .max(256)
    .optional(),
});
export type Server = z.infer<typeof server>;
const state = z.strictObject({
  servers: z.array(server).max(64),
  preferences: api.preferences.input,
  rules: z.record(z.string(), z.boolean()),
  folders: z.array(z.string()).max(48),
});
export type State = z.infer<typeof state>;
export function sameCatalog(s: Server, tools: Pick<CatalogItem, "name" | "revision">[]) {
  const byName = new Map(tools.map((t) => [t.name, t.revision]));
  return (
    s.catalog?.length === tools.length && s.catalog.every((t) => byName.get(t.name) === t.revision)
  );
}
export type Key = Pick<Server, "serverId" | "version">;
export type Methods = Handlers<typeof ConnectApi>;
export type Storage = Pick<ConnectServer, "storage">["storage"];
export const done = { ok: true } as const;
export function lookup(s: State, key: Key) {
  return (
    s.servers.find((x) => x.serverId === key.serverId && x.version === key.version) ??
    fail("plan_expired")
  );
}

export async function storage(machine: Machine, vault: Vault) {
  await mkdir(machine.dir, { recursive: true, mode: 0o700 });
  const file = join(machine.dir, "connect.json");
  const limit = 8 * 1024 * 1024;
  let data: State = {
    servers: [],
    preferences: { menu: true, priority: "project", scanHome: false },
    rules: {},
    folders: [],
  };
  let damaged = false;
  try {
    data = state.parse(JSON.parse((await readRegular(file, limit)).toString("utf8")));
    for (const s of data.servers) checkDraft(s.draft);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") damaged = true;
  }
  const listeners = new Set<() => void>();
  const stop = new AbortController();
  const present = () => {
    if (damaged) fail("connect_storage");
    if (stop.signal.aborted) fail("closed");
    return data;
  };
  function notify() {
    for (const fn of listeners) fn();
  }
  let tail = Promise.resolve();
  // Each mutation sees the latest committed state. Never hold the write queue during network I/O.
  function write(mutate: (next: State) => void) {
    const result = tail.then(async () => {
      const next = structuredClone(present());
      mutate(next);
      const text = JSON.stringify(state.parse(next));
      if (Buffer.byteLength(text) > limit) fail("connect_storage");
      await atomicFile(file, text);
      data = next;
      notify();
    });
    tail = result.catch(() => {});
    return result;
  }
  function name(serverId: string, key: string) {
    return `connect/${serverId}/${key}`;
  }
  async function forget(serverId: string, item?: z.infer<typeof ref>) {
    if (item) await vault({ action: "delete", name: name(serverId, item.id) }).catch(() => {});
  }
  async function get(serverId: string, item: z.infer<typeof ref>) {
    try {
      const { value } = await vault({ action: "get", name: name(serverId, item.id) });
      if (!value) fail("connect_missing");
      return JSON.parse(value) as unknown;
    } catch {
      fail("connect_missing");
    }
  }
  async function put(serverId: string, content: unknown) {
    const id = randomUUID();
    const value = JSON.stringify(content);
    const key = name(serverId, id);
    try {
      const saved = await vault({ action: "put", name: key, value });
      const verified = await vault({ action: "get", name: key });
      if (verified.value !== value || verified.storage !== saved.storage) fail("vault_failed");
      return { id, storage: saved.storage };
    } catch {
      await vault({ action: "delete", name: key }).catch(() => {});
      fail("vault_failed");
    }
  }
  async function values(s: Server) {
    return s.values ? api.save.input.shape.values.parse(await get(s.serverId, s.values)) : [];
  }
  return {
    machine,
    present,
    write,
    put,
    get,
    forget,
    values,
    notify,
    signal: stop.signal,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async close() {
      stop.abort();
      listeners.clear();
      await tail;
    },
  };
}
export type Store = Awaited<ReturnType<typeof storage>>;

export function plans(
  db: Store,
  login: (s: Server) => {
    discover?: (challenge: string | null, signal: AbortSignal) => Promise<void>;
    token?: () => Promise<string>;
    rejected?: (token: string) => Promise<void>;
  },
  retire: (id: string) => void,
) {
  const { machine } = db;
  const plans = new Map<string, { preview: ConnectPreview; stamp?: string; replace?: Key }>();
  const reviews = new Map<
    string,
    { server: Server; tools: CatalogItem[]; skipped: number; expiresAt: number }
  >();
  const probes = new Map<string, AbortController>();
  const preview: Methods["preview"] = async ({ draft, replace }) => {
    if (replace) lookup(db.present(), replace);
    const program = await resolveProgram(machine, draft);
    const preview = {
      draft,
      planId: randomUUID(),
      executable: program?.file,
      expiresAt: Date.now() + 300000,
    };
    for (const [id, p] of plans)
      if (p.preview.expiresAt <= Date.now() || plans.size >= 24) plans.delete(id);
    plans.set(preview.planId, {
      preview: structuredClone(preview),
      replace,
      stamp: program?.stamp,
    });
    return preview;
  };
  const save: Methods["save"] = async ({ planId, values }) => {
    const p = plans.get(planId);
    plans.delete(planId);
    if (!p || p.preview.expiresAt <= Date.now()) fail("plan_expired");
    const { draft } = p.preview;
    if ((await resolveProgram(machine, draft))?.stamp !== p.stamp) fail("plan_expired");
    valuesFor(machine, draft, values);
    let old = p.replace ? lookup(db.present(), p.replace) : undefined;
    const serverId = old?.serverId ?? randomUUID();
    const version = randomUUID();
    const saved = values.length ? await db.put(serverId, values) : undefined;
    try {
      await db.write((next) => {
        const row: Server = {
          serverId,
          version,
          draft,
          stamp: p.stamp,
          values: saved,
          revision: randomUUID(),
          changed: false,
        };
        if (old) {
          old = lookup(next, old);
          next.servers.splice(next.servers.indexOf(old), 1, row);
        } else next.servers.push(row);
      });
    } catch (e) {
      await db.forget(serverId, saved);
      throw e;
    }
    retire(serverId);
    probes.get(serverId)?.abort();
    await db.forget(serverId, old?.values);
    await db.forget(serverId, old?.auth);
    await db.forget(serverId, old?.registration);
    return { serverId, version };
  };
  const remove: Methods["remove"] = async (key) => {
    let old = lookup(db.present(), key);
    await db.write((next) => {
      old = lookup(next, key);
      next.servers.splice(next.servers.indexOf(old), 1);
      for (const k of Object.keys(next.rules)) if (k.includes(key.serverId)) delete next.rules[k];
    });
    retire(key.serverId);
    probes.get(key.serverId)?.abort();
    await db.forget(key.serverId, old.values);
    await db.forget(key.serverId, old.auth);
    await db.forget(key.serverId, old.registration);
    return done;
  };
  const probe: Methods["probe"] = async (key) => {
    const s = lookup(db.present(), key);
    if (probes.has(s.serverId) || probes.size >= 2) fail("busy");
    const stop = new AbortController();
    probes.set(s.serverId, stop);
    const signal = AbortSignal.any([db.signal, stop.signal]);
    let dir: string | undefined;
    try {
      const values = await db.values(s);
      dir = await mkdtemp(join(tmpdir(), "oc-probe-"));
      const peer = await openClient(machine, s, dir, values, login(s), signal);
      try {
        const { tools, skipped } = await peer.catalog(signal);
        if (lookup(db.present(), key).revision !== s.revision || signal.aborted)
          fail("plan_expired");
        if (s.catalog && !s.changed && !sameCatalog(s, tools)) {
          await db.write((next) => {
            const row = lookup(next, key);
            if (row.revision !== s.revision || signal.aborted) fail("plan_expired");
            row.changed = true;
          });
          retire(s.serverId);
        }
        const reviewId = randomUUID();
        for (const [id, r] of reviews)
          if (r.expiresAt <= Date.now() || reviews.size >= 8 || r.server.serverId === s.serverId)
            reviews.delete(id);
        reviews.set(reviewId, { server: s, tools, skipped, expiresAt: Date.now() + 300000 });
        return {
          reviewId,
          skipped,
          tools: api.probe.output.shape.tools.parse(tools.map(publicTool)),
        };
      } finally {
        await peer.close();
      }
    } catch (e) {
      if (stop.signal.aborted) fail("cancelled");
      if (e instanceof ServiceError) throw e;
      fail();
    } finally {
      probes.delete(key.serverId);
      if (dir) await rm(dir, { force: true, recursive: true, maxRetries: 3 });
    }
  };
  const accept: Methods["accept"] = async (key) => {
    const review = reviews.get(key.reviewId);
    reviews.delete(key.reviewId);
    if (
      !review ||
      review.server.serverId !== key.serverId ||
      review.server.version !== key.version ||
      review.expiresAt <= Date.now()
    )
      fail("plan_expired");
    await db.write((next) => {
      const row = lookup(next, key);
      if (row.revision !== review.server.revision) fail("plan_expired");
      row.skipped = review.skipped;
      row.catalog = review.tools.map(({ revision, ...item }) => ({
        ...publicTool(item),
        revision,
      }));
      row.revision = randomUUID();
      row.changed = false;
    });
    retire(key.serverId);
    return done;
  };
  const cancelProbe: Methods["cancelProbe"] = async (key) => {
    lookup(db.present(), key);
    probes.get(key.serverId)?.abort();
    return done;
  };
  return { preview, save, remove, probe, cancelProbe, accept };
}

export function publicTool({ name, description, schema, app }: Omit<CatalogItem, "revision">) {
  return { name, description, schema, app };
}
