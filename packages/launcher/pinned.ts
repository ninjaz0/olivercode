import { request } from "node:http";
import { isIP, type Socket } from "node:net";
import { connect } from "node:tls";
import { networkRelay } from "./proxy.ts";

// The MCP gateway already validated this exact IP. The loopback hop must use
// the hostname for PAC and TLS, but CONNECT only to the pinned address.
export async function pinnedConnection(
  url: URL,
  ip: string,
  signal: AbortSignal,
  relay = networkRelay(),
) {
  if (!relay || url.protocol !== "https:") return;
  const target = new URL(relay);
  const endpoint = `${url.hostname}:${url.port || 443}`;
  const socket = await new Promise<Socket>((resolve, reject) => {
    const req = request({
      hostname: target.hostname,
      port: target.port,
      method: "CONNECT",
      path: endpoint,
      agent: false,
      signal,
      headers: {
        host: endpoint,
        "oc-pinned-address": ip,
        "proxy-authorization": `Basic ${Buffer.from(`${target.username}:${target.password}`).toString("base64")}`,
      },
    });
    req.once("error", reject);
    req.once("connect", (reply, socket, head) => {
      if (reply.statusCode !== 200 || head.length || signal.aborted) {
        socket.destroy();
        reject(new Error("connect_failed"));
        return;
      }
      resolve(socket);
    });
    req.end();
  });
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return connect({ socket, host, servername: isIP(host) ? undefined : host });
}
