import { createHash, randomUUID } from "node:crypto";
import {
  BalanceApi,
  type BalanceRecord,
  type BalanceRow,
  type Quota,
  type Service,
  ServiceError,
  serviceAddress,
} from "@olivercode/contracts";
import type { Vault } from "../../setup/src/secrets.ts";

const invalid = (): never => {
  throw new ServiceError("quota_format");
};
function object(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}
function list(value: unknown) {
  return Array.isArray(value) ? value.map(object) : [];
}
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const hash = (...v: unknown[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function stamp(value: unknown, now: number) {
  const at = number(value) ?? Date.parse(str(value) ?? "");
  return at >= 0 && at <= now ? Math.trunc(at) : now;
}
export function balances(s: BalanceRecord, data: unknown, now = Date.now()) {
  const sourceId = s.sourceId,
    name = s.name;
  const raw = object(data);
  const rows: BalanceRow[] = [];
  function add(
    provider: string,
    identity: string | undefined,
    index: number,
    window: string,
    m: Record<string, unknown>,
    at = now,
  ) {
    const used = number(m.usedPercent ?? m.used_percent ?? m.utilization);
    const left = number(m.remainingPercent) ?? (used === undefined ? undefined : 100 - used);
    const usedAmount = number(m.used),
      limit = number(m.limit);
    const remaining =
      number(m.remaining) ??
      (usedAmount !== undefined && limit !== undefined ? limit - usedAmount : undefined);
    if (remaining === undefined && left === undefined) return;
    const reset = number(m.reset_at);
    const when =
      reset !== undefined ? new Date(reset * 1000).toISOString() : str(m.resetsAt ?? m.resets_at);
    const account = identity ? hash(provider.toLowerCase(), identity) : hash(sourceId, index);
    rows.push({
      sourceId,
      name,
      account,
      window,
      at,
      uncertain: !identity,
      remaining,
      percent: left === undefined ? undefined : Math.max(0, Math.min(left, 100)),
      unit: str(m.unit),
      reset: when,
    });
  }
  if (s.kind === "official") {
    for (const pool of list(raw.pools))
      for (const meter of list(pool.meters)) {
        add(
          "official",
          s.agentId,
          0,
          str(meter.label ?? meter.window ?? pool.label) ?? String(meter.meterId),
          meter,
        );
      }
  } else if (s.kind === "openrouter") {
    const key = object(raw.data);
    add("openrouter", str(key.id), 0, "余额", { remaining: key.limit_remaining, unit: "USD" });
  } else if (s.kind === "newapi") {
    const user = object(raw.data);
    if (raw.success === false || (!number(user.id) && !s.userId)) return invalid();
    add(new URL(s.address ?? "").origin, String(user.id ?? s.userId), 0, "余额", {
      remaining: user.quota,
      unit: "点",
    });
  } else {
    if (s.kind === "http" && raw.version !== undefined && raw.version !== 1) return invalid();
    const accounts = list(s.kind === "cliproxy" ? raw.files : raw.accounts);
    if (!accounts.length && s.kind === "http") accounts.push(raw);
    for (const [index, a] of accounts.entries()) {
      const provider = str(a.provider ?? a.providerId ?? a.type);
      const identity = provider ? str(a.accountId ?? a.account_id ?? a.accountKey) : undefined;
      const at = stamp(a.updatedAt ?? a.fetchedAt ?? raw.updatedAt, now);
      const meter = (key: string, m: Record<string, unknown>) =>
        add(provider ?? s.kind, identity, index, key, m, at);
      const windows = list(a.windows ?? a.limits);
      for (const [i, w] of windows.entries())
        meter(str(w.label ?? w.window ?? w.id) ?? `窗口 ${i + 1}`, w);
      if (!windows.length) meter("余额", a);
      const rate = object(a.rate_limit ?? object(a.quota).rate_limit);
      for (const [key, label] of [
        ["primary_window", "主窗口"],
        ["secondary_window", "周额度"],
      ] as const)
        meter(label, object(rate[key]));
      meter("5 小时", object(a.five_hour));
      meter("7 天", object(a.seven_day));
      for (const pool of list(object(a.quota).pools))
        for (const m of list(pool.meters))
          meter(str(m.label ?? m.window ?? m.meterId) ?? "余额", m);
    }
  }
  if (!rows.length) return invalid();
  return BalanceApi.methods.list.output.shape.rows.parse(rows);
}
export function recentBalances(rows: BalanceRow[]) {
  const seen = new Map<string, BalanceRow>();
  for (const row of rows) {
    const key = JSON.stringify([row.account, row.window, row.unit, row.remaining === undefined]);
    if ((seen.get(key)?.at ?? -1) <= row.at) seen.set(key, row);
  }
  return [...seen.values()];
}
async function http(s: BalanceRecord, value: string | undefined, signal: AbortSignal) {
  const address = serviceAddress.parse(s.address);
  const url = new URL(address);
  if (url.pathname === "/") {
    if (s.kind === "newapi") url.pathname = "/api/user/self";
    if (s.kind === "openrouter") url.pathname = "/api/v1/key";
    if (s.kind === "cliproxy") url.pathname = "/v0/management/auth-files";
  }
  const headers = new Headers({ accept: "application/json" });
  if (value) headers.set("authorization", `Bearer ${value}`);
  if (s.kind === "newapi" && s.userId) headers.set("New-Api-User", s.userId);
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal,
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ServiceError([401, 403].includes(response.status) ? "quota_auth" : "quota_failed");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > 4 * 1024 * 1024) {
      await reader.cancel();
      return invalid();
    }
    chunks.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

interface Options {
  initial: BalanceRecord[];
  save(records: BalanceRecord[]): Promise<void>;
  vault?: Vault;
  official(agentId: string, refresh: boolean): Promise<Quota>;
  allowNetwork(): boolean;
  read?: typeof http;
}
export function createBalances(o: Options): Service<typeof BalanceApi> & { start(): void } {
  const vault =
    o.vault ??
    (async () => {
      throw new ServiceError("quota_offline");
    });
  let records = o.initial,
    closed = false;
  const listeners = new Set<() => void>();
  const snapshots = new Map<string, BalanceRow[]>();
  const errors = new Map<string, string>();
  const requests = new Map<string, AbortController>();
  const secret = (id: string) => `quota/${id}`;
  const notify = () => {
    if (!closed) for (const fn of listeners) fn();
  };
  const find = (id: string) => records.find((s) => s.sourceId === id);
  const requireSource = (id: string) => find(id) ?? invalid();
  async function refresh(sourceId: string, explicit = true) {
    const s = requireSource(sourceId);
    if (!s.enabled || closed || requests.has(sourceId)) return {};
    const control = new AbortController();
    requests.set(sourceId, control);
    notify();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(15000)]);
    try {
      let data: unknown;
      let token: string | undefined;
      if (s.kind === "official") data = await o.official(s.agentId ?? "", explicit);
      else {
        if (!o.allowNetwork()) throw new ServiceError("quota_offline");
        if (s.secret) {
          token = (await vault({ action: "get", name: secret(s.secret) })).value;
          if (!token) throw new ServiceError("quota_auth");
        }
        signal.throwIfAborted();
        data = await (o.read ?? http)(s, token, signal);
      }
      signal.throwIfAborted();
      if (find(sourceId) !== s || closed) return {};
      const rows = balances(s, data);
      if (
        token &&
        rows.some((r) => [r.window, r.unit].some((field) => field?.includes(token ?? "")))
      )
        return invalid();
      snapshots.set(sourceId, rows);
      errors.delete(sourceId);
    } catch (error) {
      if (find(sourceId) === s && !closed)
        errors.set(sourceId, error instanceof ServiceError ? error.code : "quota_failed");
    } finally {
      if (requests.get(sourceId) === control) {
        requests.delete(sourceId);
        notify();
      }
    }
    return {};
  }
  let tail = Promise.resolve();
  function update<T>(work: () => Promise<T>) {
    const p = tail.then(work);
    tail = p.then(
      () => {},
      () => {},
    );
    return p;
  }
  async function replace(id: string, next?: BalanceRecord) {
    const old = find(id);
    const list = records.filter((r) => r.sourceId !== id);
    if (next) list.push(next);
    await o.save(list);
    records = list;
    requests.get(id)?.abort();
    requests.delete(id);
    snapshots.delete(id);
    errors.delete(id);
    if (old?.secret && old.secret !== next?.secret)
      await vault({ action: "delete", name: secret(old.secret) }).catch(() => {});
    notify();
    if (next?.enabled) void refresh(id, false);
  }
  function auto() {
    for (const s of records) if (s.enabled) void refresh(s.sourceId, false);
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    start() {
      auto();
      timer = setInterval(auto, 300000).unref();
    },
    handlers: {
      async list() {
        return {
          sources: records.map(({ secret: _, ...s }) => ({
            ...s,
            busy: requests.has(s.sourceId),
            error: errors.get(s.sourceId),
          })),
          rows: recentBalances([...snapshots.values()].flat()),
        };
      },
      save: ({ sourceId, draft, value }) =>
        update(async () => {
          const old = sourceId ? requireSource(sourceId) : undefined;
          if (
            draft.kind === "official"
              ? !draft.agentId || draft.address || value
              : !draft.address || draft.agentId
          )
            return invalid();
          if (value && [draft.name, draft.address, draft.userId].some((v) => v?.includes(value)))
            return invalid();
          const id = sourceId ?? randomUUID();
          const next: BalanceRecord = { ...draft, sourceId: id };
          if (value) {
            next.secret = randomUUID();
            next.storage = (
              await vault({ action: "put", name: secret(next.secret), value })
            ).storage;
          } else if (old?.secret && draft.kind !== "official") {
            if (
              old.address !== draft.address ||
              old.kind !== draft.kind ||
              old.userId !== draft.userId
            )
              throw new ServiceError("quota_auth");
            next.secret = old.secret;
            next.storage = old.storage;
          }
          try {
            await replace(id, next);
          } catch (error) {
            if (value && next.secret)
              await vault({ action: "delete", name: secret(next.secret) }).catch(() => {});
            throw error;
          }
          return { sourceId: id };
        }),
      refresh: ({ sourceId }) => refresh(sourceId),
      enable: ({ sourceId, enabled }) =>
        update(async () => {
          await replace(sourceId, { ...requireSource(sourceId), enabled });
          return {};
        }),
      remove: ({ sourceId }) =>
        update(async () => {
          requireSource(sourceId);
          await replace(sourceId);
          return {};
        }),
    },
    subscribe(fn) {
      const change = () => fn({ type: "balances_changed" });
      listeners.add(change);
      return () => listeners.delete(change);
    },
    async close() {
      closed = true;
      clearInterval(timer);
      for (const c of requests.values()) c.abort();
      listeners.clear();
      await tail;
    },
  };
}
