import { spawn } from "node:child_process";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  type ComputerRoute,
  REMOTE_PATH,
  type RemoteTransport,
  ServiceError,
} from "@olivercode/contracts";
import { home } from "../network.ts";

const local = "127.0.0.1";
export function route(input: ComputerRoute): ComputerRoute {
  let u: URL;
  try {
    u = new URL(input.origin);
  } catch {
    throw new ServiceError("invalid_route");
  }
  if (
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.hash ||
    u.search ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        Number(u.port) >= 1024 &&
        (home(u.hostname) || u.hostname === local))
    ) ||
    (input.ssh !== undefined &&
      (u.protocol !== "http:" ||
        u.hostname !== local ||
        !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(input.ssh)))
  )
    throw new ServiceError("invalid_route");
  return { origin: u.origin, ssh: input.ssh };
}
export interface Link {
  send: RemoteTransport;
  close: () => Promise<void>;
}
const systemSSH =
  process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe")
    : "/usr/bin/ssh";
async function freePort() {
  const listener = createServer();
  await new Promise<void>((resolve, reject) =>
    listener.once("error", reject).listen({ host: local, port: 0, exclusive: true }, resolve),
  );
  const address = listener.address();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  if (!address || typeof address === "string") throw new ServiceError("ssh_busy");
  return address.port;
}
export function link(input: ComputerRoute, sshBin = systemSSH, prefix: string[] = []): Link {
  const { origin, ssh } = route(input);
  const url = new URL(origin);
  const abort = new AbortController();
  let tunnel: Promise<number> | undefined;
  let dead = false;
  let terminate = async () => {};
  async function forward() {
    const port = await freePort();
    abort.signal.throwIfAborted();
    const child = spawn(
      sshBin,
      [
        ...prefix,
        "-NT",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=2",
        "-L",
        `${local}:${port}:${local}:${url.port}`,
        "--",
        ssh ?? "",
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    const done = new Promise<void>((resolve) => {
      const end = () => {
        dead = true;
        resolve();
      };
      child.once("exit", end);
      child.once("error", end);
    });
    terminate = async () => {
      if (!dead) child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (!dead) child.kill("SIGKILL");
      }, 1500);
      await done;
      clearTimeout(timer);
    };
    return port;
  }
  const send: RemoteTransport = async (message) => {
    const body = JSON.stringify(message);
    if (ssh) tunnel ??= forward();
    const port = tunnel ? await tunnel : url.port || 443;
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(message.type === "open" ? 9000 : 60000),
    ]);
    // Only the unauthenticated channel opening can wait for ssh to start listening.
    for (;;) {
      signal.throwIfAborted();
      if (dead) throw new ServiceError("ssh_failed");
      try {
        return await new Promise<unknown>((resolve, reject) => {
          const request = url.protocol === "https:" ? https : http;
          const req = request(
            {
              hostname: url.hostname,
              port,
              method: "POST",
              path: REMOTE_PATH,
              agent: false,
              signal,
              headers: {
                host: url.host,
                origin,
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
              },
            },
            (response) => {
              const chunks: Buffer[] = [];
              let n = 0;
              response.on("data", (part: Buffer) => {
                n += part.length;
                if (n > 64 * 1024 * 1024) response.destroy(new ServiceError("too_large"));
                else chunks.push(part);
              });
              response.on("error", reject);
              response.on("end", () => {
                if (response.statusCode === 429) return reject(new ServiceError("slow_down"));
                try {
                  resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                  reject(new ServiceError("unavailable"));
                }
              });
            },
          );
          req.on("error", reject);
          req.end(body);
        });
      } catch (error) {
        if (
          !ssh ||
          message.type !== "open" ||
          (error as NodeJS.ErrnoException).code !== "ECONNREFUSED"
        )
          throw error;
        await wait(100, undefined, { signal });
      }
    }
  };
  return {
    send,
    async close() {
      abort.abort();
      await tunnel?.catch(() => {});
      await terminate();
    },
  };
}
