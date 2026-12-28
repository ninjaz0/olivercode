import { execFile } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { type AppSettings, effectiveSettings, ServiceError } from "@olivercode/contracts";
import { z } from "zod";
import { atomic } from "../../desktop/src/storage.ts";
import { type Grants, HostMessage, WorkerMessage } from "../../desktop/src/transport.ts";
import {
  type Call,
  type Push,
  parseCall,
  parseEvent,
  parseResult,
  type Reply,
  respond,
  secretCall,
} from "../../desktop/src/wire.ts";
import { authorizeCli } from "./scope.ts";

export const version = "0.1.0";
const protocol = 1;
const token = () => randomBytes(32).toString("hex");
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const description = z.strictObject({
  id: hex,
  key: hex,
  version: z.string(),
  protocol: z.int(),
  background: z.boolean(),
  realAI: z.boolean(),
});
const proof = (key: string, value: string) => createHmac("sha256", key).update(value).digest("hex");
function matches(expected: string, received: unknown) {
  return (
    hex.safeParse(received).success &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(received as string))
  );
}
const windows = process.platform === "win32";
const address = (id: string) =>
  windows
    ? `\\\\.\\pipe\\olivercode-${id}`
    : `/tmp/oc-${process.getuid?.()}-${id.slice(0, 32)}.sock`;
type Role = "cli" | "desktop";
const descriptor = (root: string, role: Role) => join(root, "local", `${role}.json`);
const failure = () => new ServiceError("engine_unavailable");

async function privateDirectory(root: string) {
  const dir = join(root, "local");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
  )
    throw new ServiceError("unsafe_profile");
  if (windows) {
    const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const run = promisify(execFile);
    const { stdout } = await run(join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
      windowsHide: true,
    });
    const sid = stdout.match(/S-1-[0-9-]+/)?.[0];
    if (!sid) throw new ServiceError("unsafe_profile");
    await run(
      join(system, "icacls.exe"),
      [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
      { windowsHide: true },
    );
  }
  return dir;
}

// A separate, empty lock file. The OS releases its transaction on process
// death. No stale PID timeout or unlink race can admit a second writer.
export async function ownership(root: string) {
  const dir = await privateDirectory(root);
  const { DatabaseSync } = await import("node:sqlite");
  return () => {
    const lock = new DatabaseSync(join(dir, "owner.lock"));
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (e) {
      lock.close();
      if ((e as { errcode?: number }).errcode === 5) return;
      throw e;
    }
    return () => lock.close();
  };
}
export async function claim(root: string) {
  return (await ownership(root))();
}

function frame(socket: Socket, receive: (data: unknown) => void) {
  let pending = "";
  socket.setEncoding("utf8");
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk: string) => {
    pending += chunk;
    try {
      for (let pos = pending.indexOf("\n"); pos !== -1; pos = pending.indexOf("\n")) {
        const raw = pending.slice(0, pos);
        pending = pending.slice(pos + 1);
        receive(JSON.parse(raw));
        if (socket.destroyed) return;
      }
      if (pending.length > 160 * 1024 * 1024) socket.destroy();
    } catch {
      socket.destroy();
    }
  });
  return (data: unknown) => {
    if (socket.destroyed) return;
    if (socket.writableLength > 160 * 1024 * 1024) {
      socket.destroy();
      return;
    }
    socket.write(`${JSON.stringify(data)}\n`);
  };
}
type Snapshot = Extract<WorkerMessage, { type: "ready" }>;
type Endpoint = {
  background: boolean;
  realAI: boolean;
  allowed(role: Role): boolean;
  snapshot(): Promise<Snapshot>;
  call(call: Call, grants?: Grants): Promise<unknown>;
};
export async function serve(root: string, endpoint: Endpoint) {
  const id = token();
  const keys = { cli: token(), desktop: token() };
  const sockets = new Set<Socket>();
  const listeners = new Set<(push: Push) => void>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let role: Role | undefined;
    const nonce = token();
    let jobs = 0;
    const listener = (push: Push) => send({ type: "push", push });
    socket.once("close", () => {
      sockets.delete(socket);
      listeners.delete(listener);
    });
    socket.setTimeout(8000, () => socket.destroy());
    const send = frame(socket, (raw) => {
      if (!role) {
        const hello = z
          .strictObject({ role: z.enum(["desktop", "cli"]), nonce: hex, proof: hex })
          .parse(raw);
        const key = keys[hello.role];
        const challenge = [hello.role, id, nonce, hello.nonce].join("/");
        if (!matches(proof(key, challenge), hello.proof)) return socket.destroy();
        role = hello.role;
        if (!endpoint.allowed(role) || (role === "desktop" && !endpoint.background)) {
          send({ error: "managed_policy" });
          return socket.end();
        }
        socket.setTimeout(0);
        send({ proof: proof(key, `ok/${challenge}`) });
        if (role === "desktop") {
          listeners.add(listener);
          void endpoint.snapshot().then(send, () => socket.destroy());
        }
        return;
      }
      const message = HostMessage.parse(raw);
      if ((message.type !== "call" && message.type !== "secret") || ++jobs > 256)
        return socket.destroy();
      const grants = message.type === "call" ? message.grants : {};
      void respond(message.call, async (call) => {
        if (role === "cli")
          await authorizeCli(call, grants, async (projectDir) => {
            const settings = await endpoint.call({ service: "settings", method: "get", input: {} });
            return effectiveSettings(settings as AppSettings, projectDir).permission;
          });
        if (role === "cli" && call.service === "remote" && call.method === "status") {
          const status = await endpoint.call(call, grants);
          return { ...(status as object), pending: undefined };
        }
        return endpoint.call(call, grants);
      }).then((reply) => {
        jobs--;
        send({ type: "reply", id: message.id, reply });
      });
    });
    send({ nonce });
  });
  server.maxConnections = 64;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address(id), () => {
      server.off("error", reject);
      resolve();
    });
  });
  async function close() {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.all(
      (["desktop", "cli"] as const).map((role) => rm(descriptor(root, role), { force: true })),
    );
  }
  try {
    if (!windows) await chmod(address(id), 0o600);
    for (const role of ["desktop", "cli"] as const)
      await atomic(
        descriptor(root, role),
        JSON.stringify({
          id,
          key: keys[role],
          protocol,
          version,
          background: endpoint.background,
          realAI: endpoint.realAI,
        }),
      );
  } catch (error) {
    await close();
    throw error;
  }
  return {
    close,
    push(event: Push) {
      for (const listener of listeners) listener(event);
    },
  };
}

export async function dial(
  root: string,
  role: Role = "cli",
  hooks?: { push(event: Push): void; disconnected(): void },
) {
  const info = await readFile(descriptor(root, role), "utf8")
    .then((raw) => description.parse(JSON.parse(raw)))
    .catch(() => {
      throw failure();
    });
  if (info.protocol !== protocol || info.version !== version)
    throw new ServiceError("host_version");
  const socket = connect(address(info.id));
  const connected = Promise.withResolvers<Snapshot | undefined>();
  const pending = new Map<number, PromiseWithResolvers<Reply>>();
  let seq = 0;
  let challenge: string | undefined;
  let authenticated = false;
  let ready = false;
  let closed = false;
  const timer = setTimeout(() => socket.destroy(), 8000);
  const send = frame(socket, (raw) => {
    if (!challenge) {
      const server = z.strictObject({ nonce: hex }).parse(raw);
      const nonce = token();
      challenge = [role, info.id, server.nonce, nonce].join("/");
      send({ role, nonce, proof: proof(info.key, challenge) });
      return;
    }
    if (!authenticated) {
      if (raw && typeof raw === "object" && "error" in raw) {
        connected.reject(new ServiceError("managed_policy"));
        return socket.destroy();
      }
      const reply = z.strictObject({ proof: hex }).parse(raw);
      if (!matches(proof(info.key, `ok/${challenge}`), reply.proof)) return socket.destroy();
      authenticated = true;
      if (role === "cli") {
        clearTimeout(timer);
        ready = true;
        connected.resolve(undefined);
      }
      return;
    }
    const message = WorkerMessage.parse(raw);
    if (message.type === "ready" && !ready) {
      clearTimeout(timer);
      ready = true;
      connected.resolve(message);
    } else if (message.type === "reply") {
      pending.get(message.id)?.resolve(message.reply);
      pending.delete(message.id);
    } else if (message.type === "push") hooks?.push(parseEvent(message.push));
    else socket.destroy();
  });
  socket.once("close", () => {
    clearTimeout(timer);
    connected.reject(failure());
    for (const job of pending.values()) job.reject(failure());
    pending.clear();
    if (ready && !closed) hooks?.disconnected();
  });
  const snapshot = await connected.promise;
  return {
    background: info.background,
    realAI: info.realAI,
    snapshot,
    async call(raw: Call, grants: Grants = {}) {
      if (socket.destroyed || closed) throw failure();
      const call = parseCall(raw);
      const id = ++seq;
      const job = Promise.withResolvers<Reply>();
      pending.set(id, job);
      try {
        send(secretCall(call) ? { type: "secret", id, call } : { type: "call", id, call, grants });
        return parseResult(call, await job.promise);
      } finally {
        pending.delete(id);
      }
    },
    close() {
      closed = true;
      socket.destroy();
    },
  };
}
