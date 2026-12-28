import { randomUUID } from "node:crypto";
import { ForgeConnect, ForgeHost, type ForgeScope, ForgeSite } from "@olivercode/contracts";
import { type Runner, runner } from "../cli.ts";
import { trusted } from "../install.ts";
import type { Host } from "../local.ts";
import { fail, hash, json, match, type Records } from "../safety.ts";
import type { Client } from "./model.ts";
import { originCommand } from "./origin.ts";
import { provider } from "./provider.ts";

export interface SiteHost {
  vault?: (
    input:
      | { action: "put"; name: string; value: string }
      | { action: "get" | "delete"; name: string },
  ) => Promise<{ storage: "memory" | "encrypted"; value?: string }>;
  run?: (name: string) => Runner;
  send?: (url: string, init: RequestInit) => Promise<Response>;
}
const slot = (id: string) => `forge/${id}`;
function originOf(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("invalid_url");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !ForgeHost.safeParse(url.hostname).success ||
    !/^\/[a-zA-Z0-9_./-]*$/.test(url.pathname) ||
    /[\p{Cc}\\]/u.test(value)
  )
    fail("invalid_url");
  return url.href.replace(/\/+$/, "");
}
export function identity(s: string) {
  if (!s) fail("login_required");
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(s) ? s : `user-${hash(s).slice(0, 18)}`;
}
async function data(response: Response) {
  if (!response.ok)
    fail(
      (
        {
          401: "login_required",
          403: "forbidden",
          404: "not_found",
          429: "rate_limited",
        } as Record<number, string>
      )[response.status] ?? (response.status < 500 ? "rejected" : "offline"),
    );
  if (!response.body) return {};
  const reader = response.body.getReader(),
    buf: Buffer[] = [];
  let bytes = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    bytes += item.value.length;
    if (bytes > 12 * 1024 * 1024) {
      await reader.cancel();
      fail("too_large");
    }
    buf.push(Buffer.from(item.value));
  }
  const raw = Buffer.concat(buf).toString();
  return raw.trim() ? json(raw) : {};
}
export function connections(host: Host, store: Records) {
  const sites = () => store.all("site", ForgeSite);
  const config = host.sites;
  async function command(name: string) {
    const fake = config?.run?.(name);
    if (fake) return fake;
    if (host.simulate || !config) fail("simulation_only");
    const path = await trusted(host.dir, host.projects, host.env, name, host.home);
    if (!path) fail("cli_missing");
    return runner(path, host.dir, host.home, host.env);
  }
  async function session(
    site: ForgeSite,
    signal?: AbortSignal,
    initial?: string,
    register = false,
  ) {
    const { kind, origin, id } = site.repo.site;
    const api = provider(site.repo);
    const cli = site.auth === "cli" ? await command(api.cli ?? fail("login_required")) : undefined;
    const secret = cli
      ? undefined
      : (initial ?? (await config?.vault?.({ action: "get", name: slot(id) }))?.value);
    if (!cli && (!secret || /[\p{Cc}]/u.test(secret))) fail("login_required");
    let bearer: string | undefined;
    if (cli && kind === "azure") {
      const result = await cli(
        [
          "account",
          "get-access-token",
          "--resource",
          "499b84ac-1321-427f-aa17-267ca6975798",
          "--query",
          "accessToken",
          "--output",
          "tsv",
        ],
        { signal },
      );
      if (result.code || !result.out.trim() || /[\p{Cc}]/u.test(result.out.trim()))
        fail("login_required");
      bearer = result.out.trim();
    }
    const request: Client = async (
      path,
      body,
      method = body ? "POST" : "GET",
      type = "application/json",
    ) => {
      if (signal?.aborted) fail("cancelled");
      if (!path.startsWith("/") || path.startsWith("//") || /[\\#\p{Cc}]/u.test(path))
        fail("invalid_url");
      if (kind === "origin") {
        if (!cli || method !== "GET") fail("cli_missing");
        return originCommand(cli, site.repo, path, signal);
      }
      if (cli && kind === "tanstack") {
        if (method !== "GET") fail("unsupported");
        const result = await cli(["api", path.slice(1)], { signal });
        if (result.code) fail(result.error);
        return json(result.out);
      }
      if (cli && kind === "gitcafe") {
        if (method !== "GET") fail("unsupported");
        const result = await cli(["api", path, "--host", api.base, "--json"], { signal });
        if (result.code) fail(result.error);
        return json(result.out);
      }
      if (cli && kind === "gitlab") {
        if (new URL(origin).pathname !== "/") fail("login_required");
        const args = [
          "api",
          "--hostname",
          new URL(origin).host,
          "--method",
          method,
          ...(body ? ["--input", "-", "--header", "Content-Type: application/json"] : []),
          path.slice(1),
        ];
        const result = await cli(args, { input: body, signal });
        if (result.code) fail(result.error);
        return json(result.out);
      }
      if (host.simulate && !config?.send) fail("simulation_only");
      const url = api.base + path;
      if (!new URL(url).href.startsWith(`${api.base}/`)) fail("invalid_url");
      const timeout = AbortSignal.timeout(30000);
      const init: RequestInit = {
        method,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
        headers: {
          ...(bearer
            ? { Authorization: `Bearer ${bearer}` }
            : api.headers(secret ?? fail("login_required"))),
          Accept: "application/json",
          "Content-Type": type,
        },
        body: body ? JSON.stringify(body) : undefined,
      };
      const response = await (config?.send ? config.send(url, init) : fetch(url, init)).catch(() =>
        fail(signal?.aborted ? "cancelled" : "offline"),
      );
      const value = await data(response);
      if (
        kind === "bitbucketDC" &&
        path.startsWith("/profile/") &&
        value &&
        typeof value === "object"
      )
        return { ...value, activeUser: response.headers.get("x-ausername") };
      return value;
    };
    const account = identity(await api.user(request));
    if (!register && account !== site.account) fail("account_mismatch");
    return { api, request, account, site };
  }
  async function connect(raw: ForgeConnect) {
    const input = ForgeConnect.parse(raw);
    const origin = originOf(input.origin);
    const id = randomUUID();
    const item = ForgeSite.parse({
      repo: {
        host: new URL(origin).hostname,
        site: { id, origin, kind: input.kind },
        owner: input.owner,
        name: input.name,
      },
      account: "pending",
      auth: input.secret ? "token" : "cli",
      publish: input.publish,
      write: input.write && !(input.kind === "tanstack" && !input.secret),
      issues: input.issues,
    });
    const { api, request, account } = await session(item, undefined, input.secret, true);
    item.account = account;
    await api.access(request);
    if (input.secret) {
      const vault = config?.vault ?? fail("vault_failed");
      try {
        const saved = await vault({ action: "put", name: slot(id), value: input.secret });
        if (
          saved.storage !== "encrypted" ||
          (await vault({ action: "get", name: slot(id) })).value !== input.secret
        )
          fail("vault_failed");
      } catch {
        await vault({ action: "delete", name: slot(id) }).catch(() => {});
        fail("vault_failed");
      }
    }
    try {
      store.put("site", id, item);
    } catch (e) {
      if (input.secret) await config?.vault?.({ action: "delete", name: slot(id) });
      throw e;
    }
    return item;
  }
  function find(s: Pick<ForgeScope, "repo"> & { account?: string }) {
    const item = store.get("site", s.repo.site?.id ?? fail(), ForgeSite) ?? fail("login_required");
    if (
      !match(item.repo, s.repo) ||
      item.repo.host !== s.repo.host ||
      (s.account && s.account !== item.account)
    )
      fail("account_mismatch");
    return item;
  }
  async function forget(id: string) {
    const item = store.get("site", id, ForgeSite) ?? fail("login_required");
    if (item.auth === "token")
      await (config?.vault ?? fail("vault_failed"))({ action: "delete", name: slot(id) });
    store.put("site", id, null);
    return item;
  }
  return {
    sites,
    connect,
    forget,
    find,
    open: (s: ForgeScope, signal?: AbortSignal) => session(find(s), signal),
  };
}
export type Connections = ReturnType<typeof connections>;
