import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { ConnectServer } from "@olivercode/contracts";
import { z } from "zod";
import { address, fail } from "./config.ts";
import { request } from "./network.ts";
import { checkProvider, client, discoverProvider, register } from "./provider.ts";
import { done, lookup, type Methods, type Server, type Store } from "./store.ts";
import { body } from "./transport.ts";

const token = z
  .string()
  .min(1)
  .max(16384)
  .regex(/^[!-~]+$/);
const reply = z.object({
  token_type: z.string().regex(/^bearer$/i),
  access_token: token,
  refresh_token: token.optional(),
  expires_in: z.coerce.number().int().positive().max(31536000).optional(),
});
const secret = z.strictObject({ access: token, refresh: token.optional() });
const random = () => randomBytes(32).toString("base64url");
const oauth = (s: Server) =>
  s.draft.target.kind === "url" ? (s.draft.target.oauth ?? s.provider) : undefined;
const resource = (s: Server) =>
  s.draft.target.kind === "url"
    ? address(s.provider?.resource ?? s.draft.target.url).href
    : fail("login_required");

export function authorization(db: Store, revoke: (id: string) => void) {
  const states = new Map<string, ConnectServer["login"]>();
  const active = new Map<string, AbortController>();
  const refreshing = new Map<string, Promise<string>>();
  const jobs = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>) {
    jobs.add(work);
    const end = () => jobs.delete(work);
    void work.then(end, end);
    return work;
  }
  function control(id: string) {
    const c = active.get(id) ?? new AbortController();
    active.set(id, c);
    return c;
  }
  function cancel(id: string) {
    active.get(id)?.abort();
    active.delete(id);
    refreshing.delete(id);
    states.delete(id);
  }
  function state(s: Server): ConnectServer["login"] {
    if (!oauth(s)) return "none";
    return (
      states.get(s.serverId) ??
      (!s.auth
        ? "required"
        : s.auth.expiresAt && s.auth.expiresAt <= Date.now()
          ? "expired"
          : "signedIn")
    );
  }
  async function clear(s: Server, status: ConnectServer["login"], expected?: string) {
    const id = s.serverId;
    if (expected && lookup(db.present(), s).auth?.id !== expected) return;
    cancel(id);
    revoke(id);
    states.set(id, status);
    let old = s.auth,
      registration = s.registration;
    await db.write((next) => {
      const row = lookup(next, s);
      old = row.auth;
      registration = row.registration;
      row.registration = undefined;
      row.auth = undefined;
      row.revision = randomUUID();
    });
    await db.forget(id, old);
    await db.forget(id, registration);
  }
  async function exchange(
    s: Server,
    fields: Record<string, string>,
    signal: AbortSignal,
    previous?: string,
  ) {
    const login = oauth(s);
    if (!login || s.draft.target.kind !== "url") fail("login_required");
    const id = s.serverId;
    const refreshing = fields.grant_type === "refresh_token";
    const clientId =
      "clientId" in login
        ? login.clientId
        : s.registration
          ? client.parse(await db.get(id, s.registration)).client_id
          : fail("login_required");
    const root = address(s.draft.target.url);
    if (new URL(resource(s)).origin !== root.origin) fail("connect_address");
    const response = await request(
      address(login.token),
      root,
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      {
        headers: new Headers({
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        }),
        body: new URLSearchParams({
          ...fields,
          client_id: clientId,
          resource: resource(s),
        }).toString(),
      },
    );
    const data = await body(response, undefined, 65536);
    signal.throwIfAborted();
    if (!response.ok) {
      if (
        refreshing &&
        z.object({ error: z.enum(["invalid_grant", "invalid_token"]) }).safeParse(data).success
      )
        await clear(s, "revoked", s.auth?.id);
      fail("login_failed");
    }
    const result = reply.parse(data);
    const value = { access: result.access_token, refresh: result.refresh_token ?? previous };
    const ref = await db.put(id, value);
    try {
      await db.write((next) => {
        signal.throwIfAborted();
        const row = lookup(next, s);
        if (row.auth?.id !== s.auth?.id || row.registration?.id !== s.registration?.id)
          fail("plan_expired");
        row.auth = {
          ...ref,
          expiresAt: result.expires_in ? Date.now() + 1000 * result.expires_in : undefined,
        };
        if (!refreshing) row.revision = randomUUID();
      });
    } catch (e) {
      await db.forget(id, ref);
      throw e;
    }
    await db.forget(id, s.auth);
    signal.throwIfAborted();
    if (!refreshing) revoke(id);
    states.delete(id);
    db.notify();
    return value.access;
  }
  async function credentials(s: Server) {
    if (!s.auth) fail("login_required");
    return secret.parse(await db.get(s.serverId, s.auth));
  }
  function forServer(s: Server) {
    if (!oauth(s))
      return {
        async discover(challenge: string | null, signal: AbortSignal) {
          if (s.draft.target.kind !== "url") return;
          const config = await discoverProvider(address(s.draft.target.url), challenge, signal);
          await db.write((next) => {
            signal.throwIfAborted();
            const row = lookup(next, s);
            if (row.revision !== s.revision || oauth(row)) fail("plan_expired");
            row.provider = config;
            row.needsClient = !config.register;
            row.revision = randomUUID();
          });
          revoke(s.serverId);
        },
      };
    const id = s.serverId;
    return {
      async token() {
        const row = lookup(db.present(), s);
        if (row.revision !== s.revision) fail("plan_expired");
        const auth = row.auth ?? fail("login_required");
        const c = control(id);
        const { access, refresh } = await credentials(row);
        c.signal.throwIfAborted();
        if (!auth.expiresAt || auth.expiresAt > Date.now() + (refresh ? 15000 : 0)) return access;
        if (!refresh) {
          await clear(row, "expired", auth.id);
          fail("login_required");
        }
        const found = refreshing.get(id);
        if (found) return found;
        const job = track(
          exchange(row, { grant_type: "refresh_token", refresh_token: refresh }, c.signal, refresh),
        );
        refreshing.set(id, job);
        try {
          return await job;
        } finally {
          if (refreshing.get(id) === job) refreshing.delete(id);
        }
      },
      async rejected(value: string) {
        const row = lookup(db.present(), s);
        if (row.auth && (await credentials(row)).access === value)
          await clear(row, "revoked", row.auth.id);
      },
    };
  }
  const login: Methods["login"] = async (key) => {
    let s = lookup(db.present(), key);
    const config = oauth(s);
    if (!config || s.draft.target.kind !== "url") fail("login_required");
    const root = address(s.draft.target.url);
    const site = address(config.authorize).origin;
    if ((site !== root.origin || key.expectedSite !== undefined) && key.expectedSite !== site)
      fail("connect_address");
    const id = s.serverId;
    cancel(id);
    const c = control(id);
    const signal = AbortSignal.any([c.signal, db.signal]);
    const setup = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    await checkProvider(config, root, setup);
    if (new URL(resource(s)).origin !== root.origin) fail("connect_address");
    const verifier = random();
    const nonce = random();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const issuer = address(config.issuer);
    let redirect = "",
      used = false;
    let timer: NodeJS.Timeout | undefined;
    const server = createServer(
      { maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
      (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Security-Policy", "default-src 'none'");
        res.setHeader("Connection", "close");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        const url = redirect && req.url ? URL.parse(req.url, redirect) : null;
        const params = url?.searchParams;
        const code = params?.get("code");
        const iss = params?.get("iss");
        if (
          !redirect ||
          used ||
          signal.aborted ||
          req.method !== "GET" ||
          req.headers.host !== new URL(redirect).host ||
          (req.headers.origin && req.headers.origin !== issuer.origin) ||
          !url ||
          url.origin + url.pathname !== redirect ||
          !req.url?.startsWith("/callback?") ||
          !params ||
          params.getAll("state").length !== 1 ||
          params.get("state") !== nonce ||
          params.getAll("iss").length > 1 ||
          (iss !== null && iss !== config.issuer) ||
          !code ||
          code.length > 2048 ||
          params.getAll("code").length !== 1 ||
          params.has("error")
        ) {
          res.writeHead(400).end("这个登录请求无效。");
          return;
        }
        used = true;
        res.end("请回到 OliverCode 查看登录结果。");
        finish();
        void track(
          exchange(
            s,
            {
              grant_type: "authorization_code",
              code,
              code_verifier: verifier,
              redirect_uri: redirect,
            },
            signal,
          ),
        ).catch(() => failed());
      },
    );
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      server.close();
    }
    function stop() {
      finish();
      server.closeAllConnections();
    }
    function failed() {
      if (signal.aborted) return;
      states.set(id, "failed");
      db.notify();
    }
    server.maxConnections = 8;
    server.on("connection", (socket) => socket.setTimeout(5000, () => socket.destroy()));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", () => {
      stop();
      failed();
    });
    const addr = server.address();
    if (!addr || typeof addr === "string" || signal.aborted) {
      stop();
      fail("login_failed");
    }
    redirect = `http://127.0.0.1:${addr.port}/callback`;
    signal.addEventListener("abort", stop, { once: true });
    let clientId: string;
    try {
      if ("clientId" in config) clientId = config.clientId;
      else {
        const registration = key.clientId?.trim()
          ? client.parse({ client_id: key.clientId.trim() })
          : config.register && !s.needsClient
            ? await register(root, config.register, redirect, setup)
            : undefined;
        setup.throwIfAborted();
        if (!registration) {
          stop();
          await db.write((next) => {
            signal.throwIfAborted();
            lookup(next, s).needsClient = true;
          });
          return {};
        }
        clientId = registration.client_id;
        const ref = await db.put(id, registration);
        try {
          await db.write((next) => {
            setup.throwIfAborted();
            const row = lookup(next, s);
            if (row.revision !== s.revision) fail("plan_expired");
            row.registration = ref;
            row.auth = undefined;
            row.revision = randomUUID();
          });
        } catch (error) {
          await db.forget(id, ref);
          throw error;
        }
        revoke(id);
        await db.forget(id, s.registration);
        await db.forget(id, s.auth);
        s = lookup(db.present(), key);
      }
      setup.throwIfAborted();
    } catch (error) {
      stop();
      throw error;
    }
    timer = setTimeout(() => {
      stop();
      failed();
    }, 120000).unref();
    states.set(id, "waiting");
    db.notify();
    const browser = address(config.authorize);
    browser.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      state: nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: resource(s),
      ...(config.scope ? { scope: config.scope } : {}),
    }).toString();
    return { browser: browser.href };
  };
  const logout: Methods["logout"] = async (key) => {
    await clear(lookup(db.present(), key), "required");
    return done;
  };
  return {
    login,
    logout,
    state,
    forServer,
    cancel,
    async close() {
      for (const id of active.keys()) cancel(id);
      await Promise.allSettled(jobs);
    },
  };
}
