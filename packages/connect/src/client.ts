import { type ConnectTool, ServiceError } from "@olivercode/contracts";
import { z } from "zod";
import { digest, fail, type Machine } from "./config.ts";
import { type Credentials, type Endpoint, transport } from "./transport.ts";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const tool = z.object({
  name: z.string().regex(/^[\p{L}\p{N}._-]{1,100}$/u),
  description: z.string().default(""),
  inputSchema: z.looseObject({ type: z.literal("object") }),
  _meta: z
    .object({
      ui: z.object({ resourceUri: z.string().optional() }).optional(),
      "ui/resourceUri": z.string().optional(),
    })
    .optional(),
});
const page = z.object({
  tools: z.array(tool).max(256),
  nextCursor: z.string().min(1).max(512).optional(),
});
export interface CatalogItem extends ConnectTool {
  revision: string;
  uri?: string;
}

export function filter(text: string, hide: Set<string>) {
  let result = text;
  for (const value of hide) if (value) result = result.replaceAll(value, "•");
  return result;
}

export function requestTimeout(method: string, kind: "local" | "url") {
  if (method === "initialize" || method === "notifications/initialized")
    return kind === "local" ? 180_000 : 30_000;
  if (method === "tools/call") return 600_000;
  return 60_000;
}

export async function openClient(
  machine: Machine,
  server: Endpoint,
  cwd: string,
  values: { name: string; value: string }[],
  credentials: Pick<Credentials, "token" | "rejected" | "discover">,
  lifetime: AbortSignal,
  startup: AbortSignal = lifetime,
) {
  const auth: Credentials = { ...credentials, version: versions[0], hide: new Set() };
  const start = AbortSignal.any([
    lifetime,
    startup,
    AbortSignal.timeout(requestTimeout("initialize", server.draft.target.kind)),
  ]);
  const peer = await transport(machine, server, cwd, values, auth, start);
  let next = 0;
  const stop = () => {
    void close().catch(() => {});
  };
  function close() {
    lifetime.removeEventListener("abort", stop);
    return peer.close();
  }
  lifetime.addEventListener("abort", stop, { once: true });
  async function rpc(method: string, params: object, signal: AbortSignal, allowed?: () => boolean) {
    try {
      const combined = AbortSignal.any([
        signal,
        lifetime,
        AbortSignal.timeout(requestTimeout(method, server.draft.target.kind)),
      ]);
      combined.throwIfAborted();
      return await peer.send(
        {
          jsonrpc: "2.0",
          method,
          params,
          id: method.startsWith("notifications/") ? undefined : ++next,
        },
        combined,
        allowed,
      );
    } catch (e) {
      await close();
      if (e instanceof ServiceError && e.code !== "connect_failed") throw e;
      fail(lifetime.aborted ? "cancelled" : "connect_unavailable");
    }
  }

  async function catalog(signal: AbortSignal) {
    const list: CatalogItem[] = [];
    const seen = new Set<string>();
    let bytes = 0;
    let cursor: string | undefined;
    let skipped = 0;
    const until = AbortSignal.any([
      signal,
      AbortSignal.timeout(requestTimeout("tools/list", server.draft.target.kind)),
    ]);
    do {
      const response = await rpc("tools/list", cursor ? { cursor } : {}, until);
      const data = page.parse(response);
      const raw = (response as { tools: unknown[] }).tools;
      for (const [index, item] of data.tools.entries()) {
        const schema = JSON.stringify(item.inputSchema);
        const uri = item._meta?.ui?.resourceUri ?? item._meta?.["ui/resourceUri"];
        if (uri && (!uri.startsWith("ui://") || uri.length > 512)) fail();
        if (seen.has(item.name) || list.length + skipped >= 256) fail();
        seen.add(item.name);
        if (Buffer.byteLength(schema) > 24 * 1024) {
          skipped++;
          continue;
        }
        const description = filter(item.description, auth.hide).slice(0, 4096).toWellFormed();
        bytes += Buffer.byteLength(schema) + Buffer.byteLength(description);
        if (
          bytes > 512 * 1024 ||
          auth.hide.has(item.name) ||
          filter(item.name, auth.hide) !== item.name ||
          filter(schema, auth.hide) !== schema
        )
          fail();
        list.push({
          name: item.name,
          description,
          schema,
          revision: digest(raw[index]),
          app: !!uri,
          uri,
        });
      }
      cursor = data.nextCursor;
      if (cursor) {
        if (seen.has(`\0${cursor}`) || seen.size - list.length - skipped >= 16) fail();
        seen.add(`\0${cursor}`);
      }
    } while (cursor);
    return { tools: list, skipped };
  }
  try {
    const init = await rpc(
      "initialize",
      {
        protocolVersion: auth.version,
        capabilities: {
          extensions: {
            "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
          },
        },
        clientInfo: { name: "OliverCode", version: "1" },
      },
      start,
    );
    auth.version = z.object({ protocolVersion: z.enum(versions) }).parse(init).protocolVersion;
    await rpc("notifications/initialized", {}, start);
    return {
      close,
      closed: peer.closed,
      rpc,
      catalog,
      clean: (text: string) => filter(text, auth.hide),
    };
  } catch (e) {
    await close();
    if (e instanceof ServiceError) throw e;
    fail();
  }
}
export type Connection = Awaited<ReturnType<typeof openClient>>;
