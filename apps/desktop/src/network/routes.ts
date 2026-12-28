import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { type ProxySelection, parseProxy, ServiceError } from "@olivercode/contracts";

export const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
export const portOf = (url: URL) => Number(url.port) || (url.protocol === "https:" ? 443 : 80);
export const label = (url?: URL) => (url ? `${url.protocol}//${url.host}` : "直连");
export type Settings = { mode: ProxySelection["mode"]; proxy?: URL };
export type Resolve = (url: string) => Promise<string>;
const local = new BlockList();
for (const [base, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
] as const)
  local.addSubnet(base, bits, base.includes(":") ? "ipv6" : "ipv4");
function matches(list: BlockList, host: string) {
  return !!isIP(host) && list.check(host, isIP(host) === 6 ? "ipv6" : "ipv4");
}
export function isLocal(host: string) {
  if (isIP(host)) return matches(local, host);
  return !host.includes(".") || /\.(?:localhost|local|lan|home\.arpa)$/i.test(host);
}
export function bypass(host: string, port: number, value: string) {
  for (const entry of value.toLowerCase().split(/[,\s]+/)) {
    if (!entry) continue;
    if (entry === "*") return true;
    if (entry.includes("/")) {
      const [ip, width] = entry.split("/");
      if (!ip || !isIP(ip) || !width) continue;
      try {
        const list = new BlockList();
        list.addSubnet(ip, Number(width), isIP(ip) === 6 ? "ipv6" : "ipv4");
        if (matches(list, host)) return true;
      } catch {
        /* Ignore a malformed exclusion, not the remaining entries. */
      }
      continue;
    }
    if (entry === host || entry === `[${host}]`) return true;
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!parts?.[1] || (parts[2] && Number(parts[2]) !== port)) continue;
    const name = parts[1].replace(/^\*?\.|^\[|\]$/g, "");
    if (host === name || host.endsWith(`.${name}`)) return true;
  }
  return false;
}
export function pac(text: string) {
  const routes: (URL | undefined)[] = [];
  for (const rule of text.split(";")) {
    const value = rule.trim();
    if (/^DIRECT$/i.test(value)) {
      routes.push(undefined);
      break;
    }
    const m = /^(PROXY|HTTP|HTTPS|SOCKS4|SOCKS5|SOCKS)\s+([^\s/@]+)$/i.exec(value);
    if (!m?.[1]) continue;
    const kind = m[1].toLowerCase();
    const parsed = parseProxy(
      `${kind === "proxy" ? "http" : kind === "socks" ? "socks4" : kind}://${m[2]}`,
    );
    if (parsed) routes.push(parsed);
  }
  return routes.length ? routes : [undefined];
}
export async function limited<T>(job: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
export function proxyVariables(source: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(source).filter(
      (pair): pair is [string, string] => /^(http|https|all|no)_proxy$/i.test(pair[0]) && !!pair[1],
    ),
  );
}
export async function systemRoutes(resolve: Resolve, url: string) {
  const answer = Promise.resolve().then(() => resolve(url));
  return pac(await limited(answer, 1800, "DIRECT"));
}
export function routes(
  resolve: Resolve,
  env: NodeJS.ProcessEnv,
  dns = async (host: string) => (await lookup(host, { all: true })).map((x) => x.address),
) {
  const read = (name: string) => env[name.toLowerCase()] || env[name];
  const no = read("NO_PROXY") ?? "";
  return async (url: URL, settings: Settings, ip?: string) => {
    const host = hostOf(url),
      port = portOf(url);
    if (isLocal(host) || bypass(host, port, no)) return [undefined];
    const inherited =
      (url.protocol === "https:" && read("HTTPS_PROXY")) || read("ALL_PROXY") || read("HTTP_PROXY");
    if (!inherited && settings.mode === "direct") return [undefined];
    // A gateway that pinned its own DNS answer must never look it up again.
    const addresses = ip ? [ip] : isIP(host) ? [host] : await limited(dns(host), 400, []);
    if (addresses.some((a) => matches(local, a) || bypass(a, port, no))) return [undefined];
    if (inherited) {
      const proxy = parseProxy(inherited);
      if (!proxy) throw new ServiceError("invalid_proxy");
      return [proxy];
    }
    if (settings.mode === "manual") {
      if (!settings.proxy) throw new ServiceError("proxy_missing");
      return [settings.proxy];
    }
    // PAC sees the destination, never tokens in a query string or userinfo.
    return systemRoutes(resolve, `${url.origin}/`);
  };
}
