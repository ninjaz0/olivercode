import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { FlowsApi, Handlers } from "@olivercode/contracts";
import type { FlowOptions } from "./actions.ts";
import { byteLimit, Inbox, verify } from "./delivery.ts";
import { type FlowStore, fail } from "./store.ts";

type Config = Parameters<Handlers<typeof FlowsApi>["configure"]>[0];
interface Route {
  flowId: string;
  address: string;
  key: string;
  storage: "memory" | "encrypted";
}
export class Hooks extends Inbox {
  readonly allowed: boolean;
  readonly secrets = new Map<string, string>();
  readonly vault: NonNullable<FlowOptions["vault"]>;
  private server?: Server;
  private port = 0;
  private closed = false;
  private queue = Promise.resolve();
  private rate = { at: 0, count: 0 };
  constructor(store: FlowStore, options: FlowOptions) {
    super(store);
    this.allowed = options.allowHooks !== false;
    this.vault =
      options.vault ??
      (async (request) => {
        if (request.action === "put") this.secrets.set(request.name, request.value);
        if (request.action === "delete") this.secrets.delete(request.name);
        return { storage: "memory", value: this.secrets.get(request.name) };
      });
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS routes(flow TEXT PRIMARY KEY,address TEXT UNIQUE,name TEXT)",
    );
  }
  private routes = new Map<string, Route>();
  async configure({ flowId, revision, secret, rotate }: Config) {
    if (!this.allowed) fail("managed_policy");
    const flow = this.store.flow(flowId, revision);
    if (flow.definition.trigger.kind !== "hook") fail();
    const prev = this.store.db.prepare("SELECT name,address FROM routes WHERE flow=?").get(flowId);
    if (!secret && !prev) fail("flow_key_missing");
    const address = rotate || !prev ? randomUUID() : String(prev.address);
    const name = secret ? `flows/${randomUUID()}` : String(prev?.name);
    if (secret) await this.vault({ action: "put", name, value: secret });
    try {
      this.store.tx(() => {
        this.store.flow(flowId, revision);
        const latest = this.store.db
          .prepare("SELECT name,address FROM routes WHERE flow=?")
          .get(flowId);
        if (latest?.name !== prev?.name || latest?.address !== prev?.address) fail();
        this.store.db
          .prepare("INSERT OR REPLACE INTO routes VALUES(?,?,?)")
          .run(flowId, address, name);
      });
    } catch (error) {
      if (secret) await this.vault({ action: "delete", name }).catch(() => {});
      throw error;
    }
    this.routes.delete(flowId);
    if (prev && secret)
      await this.vault({ action: "delete", name: String(prev.name) }).catch(() => {});
    await this.sync();
    return this.status(flowId);
  }
  async remove(flowId: string) {
    this.routes.delete(flowId);
    const row = this.store.db.prepare("SELECT name FROM routes WHERE flow=?").get(flowId);
    for (const table of ["routes", "deliveries", "dedupe", "windows", "commands"])
      this.store.db.prepare(`DELETE FROM ${table} WHERE flow=?`).run(flowId);
    if (row) await this.vault({ action: "delete", name: String(row.name) }).catch(() => {});
    await this.sync();
  }
  async status(flowId: string) {
    const flow = this.store.flow(flowId);
    const route = this.routes.get(flowId);
    return {
      url: route && this.port ? `http://127.0.0.1:${this.port}/hook/${route.address}` : undefined,
      storage: route?.storage,
      problem: !this.allowed
        ? "managed_policy"
        : !flow.enabled || !this.store.preferences.enabled
          ? "flow_disabled"
          : !route
            ? "flow_key_missing"
            : !this.port
              ? "flow_port"
              : undefined,
      deliveries: this.store.db
        .prepare("SELECT id,body FROM deliveries WHERE flow=? ORDER BY id DESC")
        .all(flowId)
        .map((r) => ({ ...JSON.parse(String(r.body)), deliveryId: Number(r.id) })),
    };
  }
  sync() {
    this.queue = this.queue.then(async () => {
      const next = new Map<string, Route>();
      if (this.allowed && !this.closed && this.store.preferences.enabled) {
        for (const f of this.store.all()) {
          if (!f.enabled || f.definition.trigger.kind !== "hook") continue;
          const row = this.store.db
            .prepare("SELECT address,name FROM routes WHERE flow=?")
            .get(f.flowId);
          if (!row) continue;
          const result = await this.vault({ action: "get", name: String(row.name) }).catch(
            () => undefined,
          );
          if (result?.value)
            next.set(f.flowId, {
              flowId: f.flowId,
              address: String(row.address),
              key: result.value,
              storage: result.storage,
            });
        }
      }
      this.routes = next;
      if (!next.size || this.closed) return this.shutdown();
      if (this.server) return;
      const server = createServer(
        { headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 16384 },
        (req, res) => {
          res.setHeader("Connection", "close");
          req.setTimeout(15000, () => req.destroy());
          void this.receive(req)
            .catch(() => 400)
            .then((status) => {
              res.statusCode = status;
              res.end();
            });
        },
      );
      server.maxConnections = 16;
      const row = this.store.db.prepare("SELECT body FROM settings WHERE id='port'").get();
      await new Promise<void>((resolve) => {
        server.once("error", () => resolve());
        server.listen(Number(row?.body ?? 0), "127.0.0.1", () => {
          const address = server.address();
          if (address && typeof address === "object") {
            this.server = server;
            this.port = address.port;
            this.store.db
              .prepare("INSERT OR REPLACE INTO settings VALUES('port',?)")
              .run(String(address.port));
          }
          resolve();
        });
      });
    });
    return this.queue;
  }
  private async receive(req: IncomingMessage) {
    if (this.closed || req.method !== "POST") return 405;
    const at = this.store.now();
    if (at - this.rate.at >= 60000) this.rate = { at, count: 0 };
    if (++this.rate.count > 240) return 429;
    const route = [...this.routes.values()].find((r) => req.url === `/hook/${r.address}`);
    if (!route) return 404;
    const id = route.flowId;
    const {
      definition: { trigger },
      revision,
    } = this.store.flow(id);
    if (trigger.kind !== "hook") return 404;
    const signature = req.headers[trigger.header.toLowerCase()];
    if (typeof signature !== "string") return this.reject(id, "signature", 401);
    if (Number(req.headers["content-length"]) > byteLimit) return this.reject(id, "too_large", 413);
    let length = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > byteLimit) return this.reject(id, "too_large", 413);
      chunks.push(chunk);
    }
    if (this.closed || this.routes.get(id) !== route) return 404;
    const raw = Buffer.concat(chunks);
    if (!verify(trigger, route.key, signature, raw)) return this.reject(id, "signature", 401);
    return this.accept(id, revision, raw);
  }
  private async shutdown() {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    this.port = 0;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  async close() {
    this.closed = true;
    await this.queue;
    await this.shutdown();
    this.routes.clear();
    this.secrets.clear();
  }
}
