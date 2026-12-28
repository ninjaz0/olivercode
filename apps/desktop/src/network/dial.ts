import { lookup } from "node:dns";
import { once } from "node:events";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { connect, type LookupFunction, type Socket } from "node:net";
import { connect as secure } from "node:tls";
import { SocksClient } from "socks";
import { hostOf, portOf } from "./routes.ts";

const ipv4first: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, order: "ipv4first" }, done);
export function authorization(proxy: URL) {
  if (!proxy.username) return {};
  const token = Buffer.from(
    `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
  ).toString("base64");
  return { "proxy-authorization": `Basic ${token}` };
}
function tunnel(proxy: URL, endpoint: string, signal: AbortSignal) {
  return new Promise<Socket>((resolve, reject) => {
    const request = proxy.protocol === "https:" ? https : http;
    const req = request({
      method: "CONNECT",
      hostname: hostOf(proxy),
      port: portOf(proxy),
      agent: false,
      signal,
      headers: { host: endpoint, ...authorization(proxy) },
      path: endpoint,
    });
    req.once("error", reject);
    req.once("connect", (reply, socket, head) => {
      if (reply.statusCode !== 200) {
        socket.destroy();
        reject(new Error(reply.statusCode === 407 ? "auth" : "offline"));
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}
async function open(host: string, port: number, signal: AbortSignal, proxy?: URL, forward = false) {
  if (proxy?.protocol.startsWith("socks")) {
    const { socket } = await SocksClient.createConnection({
      command: "connect",
      timeout: 8000,
      proxy: {
        host: hostOf(proxy),
        port: portOf(proxy),
        type: proxy.protocol.startsWith("socks4") ? 4 : 5,
        userId: decodeURIComponent(proxy.username),
        password: decodeURIComponent(proxy.password),
      },
      destination: { host, port },
    });
    if (signal.aborted) socket.destroy();
    signal.throwIfAborted();
    return socket;
  }
  if (proxy && !forward)
    return tunnel(proxy, `${host.includes(":") ? `[${host}]` : host}:${port}`, signal);
  const address = {
    ...(proxy ? { host: hostOf(proxy), port: portOf(proxy) } : { host, port }),
    // Node gives each address 250 ms by default, less than one trip across an ocean.
    // Trying IPv4 first keeps that patience from being spent on a dead IPv6 route.
    autoSelectFamilyAttemptTimeout: 2500,
    lookup: ipv4first,
  };
  const socket =
    proxy?.protocol === "https:"
      ? secure({ ...address, servername: address.host })
      : connect(address);
  try {
    await once(socket, proxy?.protocol === "https:" ? "secureConnect" : "connect", { signal });
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
export async function dial(
  url: URL,
  choices: (URL | undefined)[],
  signal: AbortSignal,
  ip?: string,
  forward = false,
  attempt?: (route?: URL) => void,
) {
  let error: unknown;
  for (const route of choices) {
    signal.throwIfAborted();
    attempt?.(route);
    try {
      const plain = forward && route?.protocol.startsWith("http") ? route : undefined;
      const socket = await open(
        // An upstream proxy routes and resolves by name. Local answers may be forged or
        // belong to another region. The pinned address protects direct connections, and
        // the caller's certificate check ties a tunnel to the name either way.
        route ? hostOf(url) : (ip ?? hostOf(url)),
        portOf(url),
        AbortSignal.any([signal, AbortSignal.timeout(8500)]),
        route,
        !!plain,
      );
      socket.on("error", () => socket.destroy());
      if (signal.aborted) socket.destroy();
      signal.throwIfAborted();
      return { socket, plain };
    } catch (e) {
      error = e;
    }
  }
  throw error ?? new Error("offline");
}
