import { credential, type Task, type ToolDocument, WidgetData } from "@olivercode/contracts";
import { z } from "zod";
import type { Call, ToolMenu } from "../../mcp/src/index.ts";
import type { AppSession } from "./apps.ts";
import { type Connection, openClient } from "./client.ts";
import { digest, fail } from "./config.ts";
import type { authorization } from "./login.ts";
import { builtins, scoped, setting } from "./scope.ts";
import { lookup, type Server, type Store, sameCatalog } from "./store.ts";

export interface Request {
  serverId: string;
  serverName: string;
  operation: string;
  revision: string;
  catalogVersion: string;
  readOnly: boolean;
  input: string;
}
type Invoke = Extract<Call, { name: "tool_call" | "tool_search" }>;
export interface Gate {
  signal: AbortSignal;
  live(): boolean;
  approve(request: Request): Promise<() => boolean>;
  publish(appRef: string, page?: ToolDocument): void;
}
export interface TurnGateway {
  menu: ToolMenu;
  start(): void;
  handle(call: Invoke, gate: Gate): Promise<unknown>;
  close(): Promise<void>;
}
export interface Provider {
  bind(task: Task, signal: AbortSignal, canCall?: boolean): TurnGateway;
  onInvalidate(handler: (serverId: string) => void): () => void;
}

const payload = z.object({
  content: z.array(z.unknown()).max(128).optional(),
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
});
const part = z.object({ type: z.literal("text"), text: z.string() });
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();

export function inputText(schema: string, value: Record<string, unknown>) {
  const raw = JSON.stringify(value);
  if (Buffer.byteLength(raw) > 24 * 1024 || credential.test(raw) || /"__proto__":/.test(raw))
    fail("connect_input");
  const spec = z
    .object({
      required: z.array(z.string()).optional(),
      properties: z.record(z.string(), z.unknown()).optional(),
      additionalProperties: z.unknown().optional(),
    })
    .parse(JSON.parse(schema));
  if (spec.required?.some((key) => !Object.hasOwn(value, key))) fail("connect_input");
  for (const [key, v] of Object.entries(value)) {
    if (!spec.properties || !Object.hasOwn(spec.properties, key)) {
      if (spec.additionalProperties === false) fail("connect_input");
      continue;
    }
    const field = z
      .object({ type: z.unknown().optional(), enum: z.array(z.unknown()).optional() })
      .safeParse(spec.properties[key]).data;
    const type = field?.type;
    if (
      typeof type === "string" &&
      !(type === "integer"
        ? Number.isSafeInteger(v)
        : type === "array"
          ? Array.isArray(v)
          : type === "null"
            ? v === null
            : type === "object"
              ? v !== null && typeof v === "object" && !Array.isArray(v)
              : typeof v === type)
    )
      fail("connect_input");
    if (field?.enum && !field.enum.includes(v)) fail("connect_input");
  }
  return raw;
}

// An app can require its result object even when the model gets a short text summary.
function widgetData(peer: Connection, response: z.infer<typeof payload>) {
  if (!response.structuredContent) return;
  try {
    const json = peer.clean(JSON.stringify(response.structuredContent));
    if (credential.test(json)) return;
    return WidgetData.safeParse(JSON.parse(json)).data;
  } catch {
    return;
  }
}

function output(peer: Connection, response: z.infer<typeof payload>) {
  const text =
    response.content
      ?.flatMap((item) => {
        const t = part.safeParse(item).data;
        return t ? [t.text] : [];
      })
      .join("\n") || JSON.stringify(response.structuredContent ?? "");
  const clean = peer.clean(text);
  let end = Math.min(clean.length, 12000);
  while (Buffer.byteLength(JSON.stringify(clean.slice(0, end))) > 22000)
    end = Math.floor(end * 0.8);
  return {
    untrusted: clean.slice(0, end).toWellFormed(),
    truncated: end < clean.length,
    isError: !!response.isError,
  };
}

type Auth = ReturnType<typeof authorization>;
export interface Hooks {
  idleMs?: number;
  readOnly?: (server: Server, tool: string, args: Record<string, unknown>) => boolean;
  snapshot?: (
    peer: Connection,
    uri: string,
    signal: AbortSignal,
    task: Task,
    serverId: string,
    session?: AppSession,
    publish?: Gate["publish"],
  ) => Promise<string | undefined>;
}

export function gateway(db: Store, auth: Auth, hooks: Hooks = {}) {
  const turns = new Set<TurnGateway>();
  const invalidate = new Set<(serverId: string) => void>();
  const active = new Map<string, Set<() => void>>();
  function changed(id: string) {
    for (const fn of invalidate) fn(id);
  }
  function retire(id: string) {
    for (const close of active.get(id) ?? []) close();
    changed(id);
  }
  const bind: Provider["bind"] = (task, signal, canCall = true) => {
    const state = db.present();
    const stop = new AbortController();
    const lifetime = AbortSignal.any([db.signal, signal, stop.signal]);
    const hidden = builtins.filter(
      (name) => !setting(state, task, { kind: "builtin", name }).enabled,
    );
    const entries = (canCall ? state.servers : []).flatMap((s) => {
      const view = scoped(state, task, s);
      if (!view.enabled) return [];
      return view.tools
        .filter((tool) => tool.enabled)
        .map((tool) => ({
          id: digest([s.serverId, s.revision, tool.name]).slice(0, 32),
          s,
          tool,
        }));
    });
    const peers = new Map<string, ReturnType<typeof slot>>();
    function slot(s: Server) {
      const id = s.serverId;
      const retired = new AbortController();
      const lease = AbortSignal.any([lifetime, retired.signal]);
      let timer: NodeJS.Timeout | undefined;
      let peer: Connection | undefined;
      let tail = Promise.resolve();
      const listeners = active.get(id) ?? new Set<() => void>();
      active.set(id, listeners);
      const retireOne = () => retired.abort();
      listeners.add(retireOne);
      function enqueue<T>(work: () => Promise<T>) {
        const result = tail.then(work);
        tail = result.then(
          () => {},
          () => {},
        );
        return result;
      }
      async function release() {
        const old = peer;
        peer = undefined;
        await old?.close();
      }
      function valid() {
        lease.throwIfAborted();
        const current = lookup(db.present(), s);
        if (current.revision !== s.revision || current.changed) fail("connect_review");
      }
      function run<T>(
        cancel: AbortSignal,
        work: (client: Connection, signal: AbortSignal, check: () => void) => Promise<T>,
      ) {
        return enqueue(async () => {
          clearTimeout(timer);
          const signal = AbortSignal.any([lease, cancel]);
          valid();
          signal.throwIfAborted();
          try {
            if (!peer || peer.closed()) {
              await release();
              const values = await db.values(s);
              valid();
              signal.throwIfAborted();
              peer = await openClient(
                db.machine,
                s,
                task.workDir,
                values,
                auth.forServer(s),
                lease,
                signal,
              );
            }
            const result = await work(peer, signal, valid);
            signal.throwIfAborted();
            timer = setTimeout(
              () => void enqueue(release).catch(() => {}),
              hooks.idleMs ?? 60000,
            ).unref();
            return result;
          } catch (e) {
            await release();
            throw e;
          }
        });
      }
      async function checkList(client: Connection, signal: AbortSignal) {
        const { tools: current } = await client.catalog(signal);
        if (!sameCatalog(s, current)) {
          await db.write((next) => {
            const row = lookup(next, s);
            if (row.revision === s.revision) row.changed = true;
          });
          retire(id);
          fail("connect_review");
        }
        return current;
      }
      return {
        run,
        checkList,
        close() {
          retired.abort();
          clearTimeout(timer);
          listeners.delete(retireOne);
          if (!listeners.size) active.delete(id);
          return enqueue(release);
        },
      };
    }
    function obtain(s: Server) {
      const peer = peers.get(s.serverId) ?? slot(s);
      peers.set(s.serverId, peer);
      return peer;
    }
    const start = async () => {
      const seen = new Set<string>();
      for (const { s } of entries) {
        if (lifetime.aborted) break;
        if (s.draft.start !== "session" || seen.has(s.serverId)) continue;
        seen.add(s.serverId);
        const peer = obtain(s);
        await peer.run(lifetime, peer.checkList).catch(() => {});
      }
    };
    let closing: Promise<void> | undefined;
    const close = () => {
      if (!closing) {
        stop.abort();
        signal.removeEventListener("abort", end);
        closing = Promise.all([...peers.values()].map((p) => p.close()))
          .then(() => {})
          .finally(() => turns.delete(turn));
      }
      return closing;
    };
    const end = () => {
      void close().catch(() => {});
    };
    const turn: TurnGateway = {
      menu: { hidden, gateway: !!entries.length },
      close,
      start() {
        void start().catch(() => {});
      },
      async handle(call, gate) {
        const live = () => {
          if (lifetime.aborted || gate.signal.aborted || !gate.live()) fail();
        };
        live();
        if (call.name === "tool_search") {
          const { id, query = "", offset = 0 } = call.args;
          const rows = entries.filter(({ s, tool }) => {
            const row = db.present().servers.find((r) => r.serverId === s.serverId);
            return (
              row?.revision === s.revision &&
              !row.changed &&
              normalize(`${s.draft.name} ${tool.name} ${tool.description}`).includes(
                normalize(query),
              )
            );
          });
          if (id) {
            const entry = rows.find((row) => row.id === id) ?? fail("connect_input");
            const info = {
              id,
              name: entry.tool.name,
              description: entry.tool.description,
              inputSchema: JSON.parse(entry.tool.schema),
            };
            while (Buffer.byteLength(JSON.stringify(info)) > 27700 && info.description.length)
              info.description = info.description
                .slice(0, Math.floor(info.description.length * 0.7))
                .toWellFormed();
            return { untrusted: info };
          }
          return {
            untrusted: rows.slice(offset, offset + 10).map(({ id, s, tool }) => ({
              id,
              server: s.draft.name,
              name: tool.name,
              summary: tool.description.split(/[\r\n。]/, 1)[0]?.slice(0, 100),
            })),
            more: offset + 10 < rows.length,
          };
        }
        const { s, tool } = entries.find((row) => row.id === call.args.id) ?? fail("connect_input");
        const latest = lookup(db.present(), s);
        if (latest.changed || latest.revision !== s.revision) fail("connect_review");
        const input = inputText(tool.schema, call.args.input);
        const allowed = await gate.approve({
          serverId: s.serverId,
          serverName: s.draft.name,
          operation: tool.name,
          input,
          revision: digest([s.version, s.revision, tool.name, input]),
          catalogVersion: s.revision,
          readOnly: !!hooks.readOnly?.(s, tool.name, JSON.parse(input)),
        });
        live();
        if (!allowed()) fail();
        const peer = obtain(s);
        return peer.run(gate.signal, async (client, signal, check) => {
          const tools = await peer.checkList(client, signal);
          const current = tools.find((t) => t.name === tool.name) ?? fail();
          live();
          check();
          if (!allowed()) fail();
          const response = payload.parse(
            await client.rpc(
              "tools/call",
              { name: tool.name, arguments: JSON.parse(input) },
              signal,
              allowed,
            ),
          );
          live();
          check();
          if (current.uri && hooks.snapshot && !response.isError) {
            const active = () => {
              if (
                lifetime.aborted ||
                signal.aborted ||
                client.closed() ||
                !gate.live() ||
                !allowed()
              )
                return false;
              const state = db.present();
              const row = state.servers.find((r) => r.serverId === s.serverId);
              if (!row || row.revision !== s.revision || row.version !== s.version) return false;
              const view = scoped(state, task, row);
              return view.enabled && view.tools.some((t) => t.name === tool.name && t.enabled);
            };
            const session: AppSession = {
              server: s.draft.name,
              tool: tool.name,
              input: client.clean(input),
              initial: output(client, response).untrusted,
              structuredContent: widgetData(client, response),
              current: active,
              call(args) {
                const raw = inputText(tool.schema, args);
                if (!active()) fail("connect_expired");
                return peer.run(signal, async (bound, stop, valid) => {
                  if (bound !== client || !active()) fail("connect_expired");
                  const list = await peer.checkList(bound, stop);
                  if (!active() || !list.some((t) => t.name === tool.name && t.uri === current.uri))
                    fail("connect_review");
                  const value = payload.parse(
                    await bound.rpc(
                      "tools/call",
                      { name: tool.name, arguments: JSON.parse(raw) },
                      stop,
                      active,
                    ),
                  );
                  valid();
                  if (!active()) fail("connect_expired");
                  const result = output(bound, value);
                  return {
                    text: result.untrusted,
                    isError: result.isError,
                    structuredContent: widgetData(bound, value),
                  };
                });
              },
            };
            await hooks
              .snapshot(client, current.uri, signal, task, s.serverId, session, (ref, page) => {
                live();
                check();
                if (active()) gate.publish(ref, page);
              })
              .catch(() => undefined);
            live();
            check();
          }
          return output(client, response);
        });
      },
    };
    turns.add(turn);
    signal.addEventListener("abort", end, { once: true });
    return turn;
  };
  return {
    bind,
    changed,
    retire,
    onInvalidate(fn: (serverId: string) => void) {
      invalidate.add(fn);
      return () => {
        invalidate.delete(fn);
      };
    },
    async close() {
      await Promise.all([...turns].map((turn) => turn.close()));
      invalidate.clear();
    },
  };
}
