import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  request as httpRequest,
  createServer as httpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest, createServer as httpsServer } from "node:https";
import { extname, join } from "node:path";
import { type HomeReply, REMOTE_PATH, type RemoteReply } from "@olivercode/contracts";
import { maxBytes } from "./devices.ts";
import { encryptedHost, type HomeIdentity } from "./home.ts";
import { failure, type Prepared } from "./routes.ts";

const mime: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
async function assets(dir: string) {
  const paths = new Map<string, { path: string; type: string }>();
  async function scan(folder: string, prefix: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!/^[\w.-]+$/.test(entry.name) || entry.name.startsWith(".")) continue;
      const path = join(folder, entry.name);
      const url = prefix + entry.name;
      if (entry.isDirectory()) await scan(path, `${url}/`);
      else if (entry.isFile()) {
        if (url === "/index.html") paths.set("/", { path, type: "text/html" });
        else {
          const type = mime[extname(url)];
          if (type) paths.set(url, { path, type });
        }
      }
    }
  }
  try {
    await scan(dir, "/");
  } catch {
    failure("missing_web");
  }
  if (!paths.has("/")) failure("missing_web");
  return paths;
}
function limit() {
  let window = 0;
  let total = 0;
  const peers = new Map<string, number>();
  return (address: string) => {
    if (Date.now() - window >= 10_000) {
      peers.clear();
      window = Date.now();
      total = 0;
    }
    if (++total > 1200) return false;
    const n = (peers.get(address) ?? 0) + 1;
    peers.set(address, n);
    return n <= 300;
  };
}
function reply(res: ServerResponse, code: number, body: RemoteReply | HomeReply) {
  if (res.destroyed) return;
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export async function listen(
  route: Prepared,
  port: number,
  webDir: string,
  dispatch: (input: unknown, controller: AbortController) => Promise<RemoteReply>,
  seen: () => void,
  identity?: HomeIdentity,
  computerIdentity?: HomeIdentity,
) {
  const files = await assets(webDir);
  const origin = new URL(route.origin);
  if (origin.protocol === "http:" && !identity && route.address !== "127.0.0.1")
    failure("missing_identity");
  const receive = identity ? encryptedHost(identity, dispatch) : dispatch;
  const sealed = computerIdentity && encryptedHost(computerIdentity, dispatch);
  const wireLimit = identity || sealed ? Math.ceil(((maxBytes + 16) * 4) / 3) + 256 : maxBytes;
  const accept = limit();
  const probe = `/ready/${randomUUID()}`;
  let active = false;
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const controller = new AbortController();
    const { signal } = controller;
    res.once("close", () => controller.abort());
    signal.addEventListener(
      "abort",
      () => {
        if (!res.writableFinished) res.destroy();
      },
      { once: true },
    );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:",
    );
    const headers = req.headers;
    if (
      headers.host !== origin.host ||
      req.headersDistinct.host?.length !== 1 ||
      (headers.origin && headers.origin !== origin.origin)
    )
      return reply(res, 403, { type: "error", code: "invalid" });
    if (req.url === probe && req.method === "HEAD") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!active) return reply(res, 503, { type: "error", code: "unavailable" });
    if (!accept(req.socket.remoteAddress ?? ""))
      return reply(res, 429, { type: "error", code: "slow_down" });
    if (req.method === "GET") {
      const file = files.get(req.url ?? "");
      if (!file) return reply(res, 404, { type: "error", code: "invalid" });
      const body = await readFile(file.path, { signal });
      if (req.url === "/") seen();
      res.writeHead(200, { "Content-Type": file.type });
      res.end(body);
      return;
    }
    if (
      req.url !== REMOTE_PATH ||
      req.method !== "POST" ||
      headers.origin !== origin.origin ||
      req.headersDistinct.origin?.length !== 1 ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers["content-type"] ?? "") ||
      headers["content-encoding"] ||
      (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin")
    )
      return reply(res, 403, { type: "error", code: "invalid" });
    function tooLarge() {
      res.setHeader("Connection", "close");
      reply(res, 413, { type: "error", code: "too_large" });
    }
    if (Number(headers["content-length"]) > wireLimit) return tooLarge();
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > wireLimit) return tooLarge();
      chunks.push(chunk);
    }
    if (!active || signal.aborted) return;
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      if (!identity && size > maxBytes) return tooLarge();
      return reply(res, 400, { type: "error", code: "invalid" });
    }
    const computer =
      sealed &&
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      (raw.type === "open" || raw.type === "sealed");
    if (!computer && !identity && size > maxBytes) return tooLarge();
    const result =
      computer && sealed ? await sealed(raw, controller) : await receive(raw, controller);
    if (active && !signal.aborted) reply(res, 200, result);
  }
  function serve(req: IncomingMessage, res: ServerResponse) {
    void handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, { type: "error", code: "unavailable" });
      else res.destroy();
    });
  }
  const server = route.tls
    ? httpsServer({ ...route.tls, minVersion: "TLSv1.2" }, serve)
    : httpServer(serve);
  server.maxConnections = 80;
  server.maxRequestsPerSocket = 120;
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.keepAliveTimeout = 4000;
  server.on("clientError", (_error, socket) => socket.destroy());
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: route.address, port, exclusive: true }, resolve);
  }).catch((e: NodeJS.ErrnoException) =>
    failure(e.code === "EADDRINUSE" ? "port_busy" : "listen_failed"),
  );
  const bound = server.address();
  if (!bound || typeof bound === "string") return failure("listen_failed");
  return {
    port: bound.port,
    activate() {
      active = true;
    },
    async check() {
      return new Promise<boolean>((resolve) => {
        const request = route.tls ? httpsRequest : httpRequest;
        const r = request(
          {
            host: route.address,
            port: bound.port,
            servername: origin.hostname,
            method: "HEAD",
            path: probe,
            agent: false,
            headers: { host: origin.host },
            signal: AbortSignal.timeout(3500),
          },
          (res) => {
            res.resume();
            resolve(res.statusCode === 204);
          },
        );
        r.on("error", () => resolve(false));
        r.end();
      });
    },
    close() {
      active = false;
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    },
  };
}
