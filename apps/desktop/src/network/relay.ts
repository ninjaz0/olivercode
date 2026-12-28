import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { isIP, type Socket } from "node:net";
import { authorization, dial } from "./dial.ts";
import type { routes, Settings } from "./routes.ts";

function clean(headers: IncomingHttpHeaders) {
  const result = { ...headers };
  const local = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "oc-pinned-address",
    ...(headers.connection ?? "").toLowerCase().split(/,\s*/),
  ];
  for (const name of local) delete result[name];
  return result;
}

// Environment-only tools cannot evaluate PAC or consistently use SOCKS. A
// per-launch, authenticated loopback hop lets Chromium decide per connection.
// CONNECT is opaque. Neither the TLS key nor the upstream password goes to a tool.
export async function relay(select: ReturnType<typeof routes>, current: () => Settings) {
  const token = randomBytes(24).toString("hex");
  const auth = `Basic ${Buffer.from(`oc:${token}`).toString("base64")}`;
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("connect", (req, client, head) => {
    client.on("error", () => client.destroy());
    if (req.headers["proxy-authorization"] !== auth) {
      client.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OliverCode"\r\nConnection: close\r\n\r\n',
      );
      return;
    }
    const stop = new AbortController();
    client.once("close", () => stop.abort());
    const address = req.url ?? "";
    const url = URL.parse(address.endsWith(":80") ? `http://${address}` : `https://${address}`);
    const ip = req.headers["oc-pinned-address"];
    if (
      !url ||
      !/^(?:\[[\da-f:]+\]|[\w.-]+):\d+$/i.test(address) ||
      (ip !== undefined && (typeof ip !== "string" || !isIP(ip)))
    ) {
      client.destroy();
      return;
    }
    void select(url, current(), ip)
      .then((choices) => dial(url, choices, stop.signal, ip))
      .then(({ socket }) => {
        client.once("close", () => socket.destroy());
        socket.once("close", () => client.destroy());
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.write(head);
        socket.pipe(client).pipe(socket);
      })
      .catch(() => client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"));
  });
  server.on("request", (incoming, outgoing) => {
    if (incoming.headers["proxy-authorization"] !== auth) {
      outgoing.writeHead(407, { "Proxy-Authenticate": 'Basic realm="OliverCode"' }).end();
      return;
    }
    const url = URL.parse(incoming.url ?? "");
    if (url?.protocol !== "http:" || url.username || url.password) {
      outgoing.writeHead(400).end();
      return;
    }
    const stop = new AbortController();
    outgoing.once("close", () => stop.abort());
    const failed = () => {
      if (!outgoing.headersSent) outgoing.writeHead(502).end();
      else outgoing.destroy();
    };
    void select(url, current())
      .then((choices) => dial(url, choices, stop.signal, undefined, true))
      .then(({ socket, plain }) => {
        const upstream = request(
          {
            createConnection: () => socket,
            method: incoming.method,
            signal: stop.signal,
            path: plain ? url.href : url.pathname + url.search,
            headers: {
              ...clean(incoming.headers),
              host: url.host,
              ...(plain ? authorization(plain) : {}),
            },
          },
          (response) => {
            outgoing.writeHead(response.statusCode ?? 502, clean(response.headers));
            response.once("error", failed).pipe(outgoing);
          },
        );
        upstream.once("error", failed);
        incoming.once("error", () => upstream.destroy()).pipe(upstream);
      })
      .catch(failed);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("relay_unavailable");
  server.unref();
  return {
    url: `http://oc:${token}@127.0.0.1:${address.port}`,
    async close() {
      const closed = once(server, "close");
      server.close();
      for (const client of sockets) client.destroy();
      await closed;
    },
  };
}
