import { type ConnectDraft, credential, ServiceError } from "@olivercode/contracts";
import { z } from "zod";
import { endTree, spawnProgram } from "../../agents/src/process.ts";
import { networkSecrets } from "../../launcher/proxy.ts";
import { address, fail, fillPath, type Machine, resolveProgram, valuesFor } from "./config.ts";
import { request } from "./network.ts";

export interface Endpoint {
  draft: ConnectDraft;
  stamp?: string;
}
type Message = { jsonrpc: "2.0"; id?: number; method: string; params: object };
interface Transport {
  closed(): boolean;
  send(message: Message, signal: AbortSignal, allowed?: () => boolean): Promise<unknown>;
  close(): Promise<void>;
}
const limit = 512 * 1024;
const envelope = z.object({ jsonrpc: z.literal("2.0"), id: z.int(), result: z.unknown() });
function reply(data: unknown, id: number) {
  const parsed = envelope.safeParse(data);
  if (!parsed.success || parsed.data.id !== id || !parsed.data.result) fail();
  return parsed.data.result;
}

export async function body(response: Response, id?: number, max = limit) {
  if (!response.body || Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    fail();
  }
  const stream =
    id !== undefined && response.headers.get("content-type")?.startsWith("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf8", { fatal: true });
  let size = 0,
    text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) fail();
      text += decoder.decode(value, { stream: true });
      if (stream) {
        const events = text.split(/\r?\n\r?\n/);
        text = events.pop() ?? "";
        for (const event of events) {
          const raw = event
            .split(/\r?\n/)
            .filter((s) => s.startsWith("data:"))
            .map((s) => s.slice(5))
            .join("\n");
          if (!raw) continue;
          const data: unknown = JSON.parse(raw);
          if (envelope.safeParse(data).data?.id === id) return data;
        }
      }
    }
    if (stream) fail();
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function remote(raw: string, fields: Record<string, string>, auth: Credentials): Transport {
  const url = address(raw);
  let session: string | undefined;
  let closed = false;
  const stop = new AbortController();
  return {
    closed: () => closed,
    async send(message, signal, allowed) {
      const headers = new Headers(fields);
      headers.set("content-type", "application/json");
      headers.set("accept", "application/json, text/event-stream");
      if (session) headers.set("mcp-session-id", session);
      if (message.method !== "initialize") headers.set("mcp-protocol-version", auth.version);
      const token = await auth.token?.();
      if (token) {
        headers.set("authorization", `Bearer ${token}`);
        auth.hide.add(token);
      }
      signal.throwIfAborted();
      if (closed || (allowed && !allowed())) fail();
      const response = await request(url, url, AbortSignal.any([signal, stop.signal]), {
        allowed,
        headers,
        body: JSON.stringify(message),
      });
      if (!response.ok || message.id === undefined) {
        await response.body?.cancel();
        if (response.status === 401 && token) await auth.rejected?.(token);
        if (response.status === 401 && !headers.has("authorization"))
          await auth.discover?.(response.headers.get("www-authenticate"), signal);
        if (!response.ok) fail(response.status === 401 ? "login_required" : "connect_failed");
        return;
      }
      if (message.method === "initialize") {
        session = response.headers.get("mcp-session-id") ?? undefined;
        if (session && !/^[!-~]{1,512}$/.test(session)) {
          await response.body?.cancel();
          fail();
        }
        if (session) auth.hide.add(session);
      }
      return reply(await body(response, message.id), message.id);
    },
    async close() {
      closed = true;
      stop.abort();
    },
  };
}

const serverRequest = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  id: z.union([z.int(), z.string().max(1024)]).optional(),
});
function local(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Transport {
  const child = spawnProgram(file, args, cwd, env);
  child.stderr.resume();
  let closing: Promise<void> | undefined;
  let pending: { id: number; resolve(value: unknown): void; reject(e: unknown): void } | undefined;
  let buffer = "";
  function close() {
    if (!closing) {
      pending?.reject(new ServiceError("connect_failed"));
      pending = undefined;
      closing = endTree(child).finally(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      });
      void closing.catch(() => {});
    }
    return closing;
  }
  child.once("error", close).once("exit", close);
  child.stdin.on("error", close);
  child.stderr.on("error", close);
  child.stdout
    .on("error", close)
    .on("end", close)
    .setEncoding("utf8")
    .on("data", (chunk: string) => {
      if (closing) return;
      try {
        buffer += chunk;
        if (buffer.length > limit) fail();
        for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
          const line = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (!line) continue;
          let data: unknown;
          try {
            data = JSON.parse(line);
          } catch {
            continue;
          }
          const inbound = serverRequest.safeParse(data).data;
          if (inbound) {
            if (inbound.id !== undefined) {
              if (child.stdin.writableLength > limit) fail();
              const response =
                inbound.method === "ping"
                  ? { result: {} }
                  : { error: { code: -32601, message: "Method not found" } };
              child.stdin.write(
                `${JSON.stringify({ jsonrpc: "2.0", id: inbound.id, ...response })}\n`,
              );
            }
            continue;
          }
          if (!data || typeof data !== "object" || !("jsonrpc" in data)) continue;
          if (!pending) fail();
          pending.resolve(reply(data, pending.id));
          pending = undefined;
        }
      } catch {
        void close();
      }
    });
  return {
    close,
    closed: () => !!closing,
    async send(message, signal, allowed) {
      if (closing || pending || (allowed && !allowed())) fail();
      signal.throwIfAborted();
      const job = Promise.withResolvers<unknown>();
      if (message.id !== undefined) pending = { ...job, id: message.id };
      child.stdin.write(`${JSON.stringify(message)}\n`);
      if (message.id === undefined) return;
      signal.addEventListener("abort", close, { once: true });
      try {
        return await job.promise;
      } finally {
        signal.removeEventListener("abort", close);
      }
    },
  };
}

export interface Credentials {
  version: string;
  hide: Set<string>;
  token?: () => Promise<string>;
  discover?: (challenge: string | null, signal: AbortSignal) => Promise<void>;
  rejected?: (token: string) => Promise<void>;
}
const windowsBase = [
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "ComSpec",
  "PATHEXT",
  "SystemDrive",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "USERNAME",
  "PROCESSOR_ARCHITECTURE",
];
const posixBase = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL"];
const proxies = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"];
export function baseEnvironment({ system, variables }: Machine, path: string) {
  const win = system.platform === "win32";
  const env: NodeJS.ProcessEnv = { PATH: path };
  const read = (key: string) =>
    variables[key] ??
    (win
      ? variables[Object.keys(variables).find((k) => k.toLowerCase() === key.toLowerCase()) ?? ""]
      : undefined);
  for (const name of win ? windowsBase : posixBase) {
    const v = read(name);
    if (v && !v.startsWith("()") && !credential.test(v) && !/[\r\n\0]/.test(v)) env[name] = v;
  }
  if (win) {
    env.SystemRoot = system.systemRoot;
    env.NoDefaultCurrentDirectoryInExePath = "1";
    env.USERPROFILE ??= system.homeDir;
  } else env.HOME ??= system.homeDir;
  for (const name of proxies) {
    const value = variables[name];
    if (!value || credential.test(value) || /[@\r\n\0?#]/.test(value) || value.startsWith("()"))
      continue;
    if (name.toLowerCase() !== "no_proxy") {
      const parsed = URL.parse(value.includes("://") ? value : `http://${value}`);
      if (
        !parsed ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        !["http:", "https:", "socks:", "socks5:", "socks5h:"].includes(parsed.protocol)
      )
        continue;
    }
    env[name] = value;
  }
  return env;
}
export async function transport(
  machine: Machine,
  server: Endpoint,
  cwd: string,
  supplied: { name: string; value: string }[],
  auth: Credentials,
  signal: AbortSignal,
) {
  const program = await resolveProgram(machine, server.draft);
  if (program?.stamp !== server.stamp) fail("plan_expired");
  const fields = valuesFor(machine, server.draft, supplied);
  for (const [name, value] of Object.entries(fields)) {
    const bearer = /^Bearer\s+/i.exec(value);
    const token = /^(?:authorization|.*(?:token|secret|password|api[-_]?key))$/i.test(name);
    if (value.length >= 8 || token || bearer || credential.test(value)) auth.hide.add(value);
    if (bearer) auth.hide.add(value.slice(bearer[0].length));
  }
  signal.throwIfAborted();
  const target = server.draft.target;
  if (target.kind === "url") {
    const raw = fillPath(target.url, fields, auth.hide);
    const url = address(raw);
    auth.hide.add(target.url);
    auth.hide.add(url.href);
    auth.hide.add(url.host);
    auth.hide.add(url.hostname);
    return remote(raw, fields, raw === target.url ? auth : { ...auth, discover: undefined });
  }
  if (!program) fail();
  for (const secret of networkSecrets()) auth.hide.add(secret);
  auth.hide.add(program.file);
  return local(program.file, target.args, cwd, {
    ...baseEnvironment(machine, program.path),
    ...fields,
  });
}
