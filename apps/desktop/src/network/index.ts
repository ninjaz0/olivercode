import { randomUUID } from "node:crypto";
import { setGlobalProxyFromEnv } from "node:http";
import { request } from "node:https";
import { join } from "node:path";
import { connect } from "node:tls";
import {
  type Handlers,
  type NetworkMethods,
  type ProxyCheck,
  type ProxySelection,
  type ProxyState,
  parseProxy,
  type proxySites,
  ServiceError,
} from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { z } from "zod";
import { type NetworkDefaults, relayEnvironment } from "../../../../packages/launcher/proxy.ts";
import { atomic, readJson } from "../storage.ts";
import { dial } from "./dial.ts";
import { relay } from "./relay.ts";
import {
  hostOf,
  label,
  proxyVariables,
  type Resolve,
  routes,
  type Settings,
  systemRoutes,
} from "./routes.ts";

const sites: Record<keyof typeof proxySites, string> = {
  codex: "https://chatgpt.com",
  claude: "https://claude.ai",
  anti: "https://antigravity.google",
  copilot: "https://github.com/features/copilot",
  opencode: "https://opencode.ai",
  kiro: "https://kiro.dev",
  grok: "https://grok.com",
  cursor: "https://cursor.com",
  pi: "https://pi.dev",
  muse: "https://dev.meta.ai",
  fx: "https://fx.sh",
  qwen: "https://qwen.ai",
  kimi: "https://kimi.com",
  buddy: "https://www.codebuddy.cn",
  trae: "https://www.trae.cn",
};
const disk = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.enum(["system", "direct"]) }),
  z.strictObject({ mode: z.literal("manual"), ref: z.uuid() }),
]);
type Saved = z.infer<typeof disk>;
type Handled = Handlers<{ methods: typeof NetworkMethods; events: z.ZodNever }>;

export async function check(
  url: URL,
  settings: Settings,
  select: ReturnType<typeof routes>,
): Promise<ProxyCheck> {
  const start = performance.now();
  const signal = AbortSignal.timeout(10000);
  let route = "直连";
  let result: ProxyCheck["result"] = "offline";
  try {
    const choices = await select(url, settings);
    const { socket } = await dial(url, choices, signal, undefined, false, (r) => {
      route = label(r);
    });
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(
          url,
          {
            signal,
            method: "HEAD",
            createConnection: () => connect({ socket, servername: hostOf(url) }),
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.once("error", reject).end();
      });
      result = status >= 200 && status < 400 ? "ok" : "blocked";
    } finally {
      socket.destroy();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (signal.aborted || code === "ETIMEDOUT") result = "timeout";
    else if (
      error instanceof Error &&
      (error.message === "auth" || /authentication/i.test(error.message))
    )
      result = "auth";
    else if (/CERT|VERIFY|TLS/.test(code)) result = "certificate";
  }
  return { site: url.host, route, ms: Math.round(performance.now() - start), result };
}

export async function networkService(
  root: string,
  vault: Vault,
  resolve: Resolve,
  source: NodeJS.ProcessEnv = process.env,
  notify: (state: { direct: boolean; idle: boolean }) => void = () => {},
  probe = check,
) {
  const path = join(root, "network.json");
  let saved: Saved = await readJson<Saved>(path, disk, { mode: "system" }).catch(() => ({
    mode: "system" as const,
  }));
  const inherited = proxyVariables(source);
  const select = routes(resolve, inherited);
  const hasEnv = Object.keys(inherited).some((k) => !/^no_proxy$/i.test(k));
  let value: Settings = { mode: saved.mode };
  let storage: ProxyState["storage"];
  const name = (ref: string) => `network/${ref}`;
  let loading: Promise<void> | undefined;
  const load = async () => {
    if (saved.mode !== "manual" || value.proxy) return;
    const ref = saved.ref;
    const item = await vault({ action: "get", name: name(ref) }).catch(() => undefined);
    if (saved.mode !== "manual" || saved.ref !== ref) return;
    const proxy = item?.value && parseProxy(item.value);
    if (proxy) {
      value = { mode: "manual", proxy };
      storage = item?.storage;
    } else storage = "missing";
  };
  const ready = () => (loading ??= load());
  // Never wait for a system proxy lookup or a keychain prompt during startup.
  const listener = await relay(
    async (url, _, ip) => {
      await ready();
      return select(url, value, ip);
    },
    () => value,
  );
  const restore = setGlobalProxyFromEnv(relayEnvironment(listener.url));
  // Nobody without a proxy should find proxy variables in their own terminal.
  // AI programs get them anyway: a proxy switched on later reaches a running one.
  let idle = value.mode !== "manual" && !hasEnv;
  let reported = "";
  async function survey() {
    if (value.mode === "system" && !hasEnv) {
      const samples = ["https://github.com", sites.claude, sites.codex, sites.anti];
      const found = await Promise.all(samples.map((url) => systemRoutes(resolve, url)));
      idle = value.mode === "system" && found.every((list) => !list[0]);
    } else idle = value.mode === "direct" && !hasEnv;
    const state = { direct: value.mode === "direct", idle };
    if (reported === JSON.stringify(state)) return;
    reported = JSON.stringify(state);
    notify(state);
  }
  void survey();
  const watch = setInterval(() => void survey(), 30000).unref();
  const defaults = (): NetworkDefaults => ({
    relay: listener.url,
    direct: value.mode === "direct",
    idle,
    inherited: Object.fromEntries(
      Object.entries(inherited).map(([key, v]) => [key, v.includes("@") ? listener.url : v]),
    ),
  });
  function state(): ProxyState {
    return {
      mode: value.mode,
      address: value.proxy && label(value.proxy),
      storage,
      inherited: hasEnv,
    };
  }
  function read(input: ProxySelection): Settings {
    if (input.mode !== "manual") return { mode: input.mode };
    const proxy = input.address === undefined ? value.proxy : parseProxy(input.address);
    if (!proxy) throw new ServiceError("invalid_proxy");
    return { mode: "manual", proxy };
  }
  let writing = false;
  const handlers: Handled = {
    async getProxy() {
      await ready();
      return state();
    },
    async setProxy(input) {
      if (writing) throw new ServiceError("busy");
      writing = true;
      try {
        await ready();
        const next = read(input);
        let record: Saved;
        let stored: ProxyState["storage"];
        if (next.mode === "manual" && next.proxy) {
          const ref = randomUUID();
          const put = await vault({ action: "put", name: name(ref), value: next.proxy.href });
          stored = put.storage;
          record = { mode: "manual", ref };
        } else record = { mode: next.mode === "direct" ? "direct" : "system" };
        try {
          await atomic(path, JSON.stringify(record));
        } catch {
          if (record.mode === "manual")
            await vault({ action: "delete", name: name(record.ref) }).catch(() => {});
          throw new ServiceError("save_failed");
        }
        const old = saved;
        saved = record;
        value = next;
        storage = stored;
        await survey();
        if (old.mode === "manual")
          await vault({ action: "delete", name: name(old.ref) }).catch(() => {});
        return state();
      } finally {
        writing = false;
      }
    },
    async testProxy(input) {
      await ready();
      const options = read(input);
      return Promise.all(
        [...new Set(["https://github.com", ...input.sites.map((id) => sites[id])])].map((site) =>
          probe(new URL(site), options, select),
        ),
      );
    },
  };
  return {
    handlers,
    defaults,
    async close() {
      clearInterval(watch);
      restore();
      await listener.close();
    },
  };
}
