import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { pinnedConnection } from "../../launcher/pinned.ts";
import { fail, loopback, plainHttp } from "./config.ts";

const special = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  special.addSubnet(ip, bits, "ipv4");
const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");
for (const [ip, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  special.addSubnet(ip, bits, "ipv6");

// Local proxies such as Clash and sing-box answer every lookup with a placeholder
// from 198.18.0.0/15 or fc00::/18 and connect to the real site themselves.
const placeholder = new BlockList();
placeholder.addSubnet("fc00::", 18, "ipv6");
export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !special.check(ip, "ipv4");
  return (
    isIP(ip) === 6 &&
    (placeholder.check(ip, "ipv6") || (unicast.check(ip, "ipv6") && !special.check(ip, "ipv6")))
  );
}
async function resolve(host: string, signal: AbortSignal) {
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([lookup(host, { all: true, order: "ipv4first" }), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
// Never resolve again between validating the entire answer and connecting. The original
// hostname still determines Host, TLS SNI and certificate verification.
export async function destination(url: URL, root: URL, signal: AbortSignal, resolver = resolve) {
  signal.throwIfAborted();
  const local = loopback(url) && loopback(root);
  const typed = url.host === root.host;
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && (local || (typed && plainHttp(url))))) ||
    url.username ||
    url.password ||
    url.hash
  )
    fail("connect_address");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = await resolver(host, signal);
  signal.throwIfAborted();
  if (!ips[0]) fail("connect_address");
  // The user typed this host, so it may well be a server inside their own network.
  // Any other host was named by a reply, and must not lead from outside to inside.
  if (!typed && !local && ips.some((v) => !publicAddress(v.address))) {
    const origin = await resolver(root.hostname.replace(/^\[|\]$/g, ""), signal);
    signal.throwIfAborted();
    if (!origin.length || origin.some((v) => publicAddress(v.address))) fail("connect_address");
  }
  return ips[0];
}
export async function request(
  url: URL,
  root: URL,
  signal: AbortSignal,
  options: {
    headers: Headers;
    body?: string;
    allowed?: () => boolean;
  },
) {
  const ip = await destination(url, root, signal);
  signal.throwIfAborted();
  if (options.allowed && !options.allowed()) fail("denied");
  const socket = await pinnedConnection(url, ip.address, signal);
  if (socket && (signal.aborted || (options.allowed && !options.allowed()))) {
    socket.destroy();
    fail("denied");
  }
  const send = url.protocol === "https:" ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const req = send(
      url,
      {
        method: options.body === undefined ? "GET" : "POST",
        signal,
        ...(socket ? { createConnection: () => socket } : { agent: false as const }),
        maxHeaderSize: 16384,
        headers: Object.fromEntries(options.headers),
        family: ip.family,
        lookup: (_name, _options, callback) => callback(null, ip.address, ip.family),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 600 || (status >= 300 && status < 400)) {
          res.destroy();
          reject(new Error("redirect"));
          return;
        }
        const headers = new Headers();
        for (const name of [
          "content-length",
          "content-type",
          "mcp-session-id",
          "www-authenticate",
        ]) {
          const value = res.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        const empty = status === 204 || status === 205;
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            headers,
            status,
          }),
        );
      },
    );
    req.once("error", reject);
    req.end(options.body);
  });
}
