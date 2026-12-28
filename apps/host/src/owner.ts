import { setTimeout as delay } from "node:timers/promises";
import { type AppSettings, type Response, ServiceError } from "@olivercode/contracts";
import type { Runtime } from "../../desktop/src/config.ts";
import type { Grants, WorkerMessage } from "../../desktop/src/transport.ts";
import type { Call, Push } from "../../desktop/src/wire.ts";
import { dial, ownership, serve } from "./channel.ts";
import { allowClient } from "./limits.ts";

type Snapshot = Extract<WorkerMessage, { type: "ready" }>;
export type Connection = "auto" | "attach" | "own" | "reconnect";
interface Worker {
  ready: Promise<Snapshot>;
  setNetwork(state: { direct: boolean; idle: boolean }): void;
  power(state: { battery: boolean; locked: boolean }): void;
  call(call: Call, grants?: Grants): Promise<unknown>;
  close(): Promise<void>;
}

async function snapshot(worker: Worker): Promise<Snapshot> {
  const request = async (input: object) =>
    (await worker.call({ service: "engine", method: "request", input })) as Response;
  const cursor = await request({ type: "events", after: 0, limit: 1 });
  const tasks = await request({ type: "tasks" });
  const settings = (await worker.call({
    service: "settings",
    method: "get",
    input: {},
  })) as AppSettings;
  if (cursor.type !== "events" || tasks.type !== "tasks")
    throw new ServiceError("engine_unavailable");
  return { type: "ready", seq: cursor.latestSeq, tasks: tasks.tasks, settings };
}

// Both kinds of owner run exactly the same utility worker. A connected window
// owns only its stream. It cannot close the service or replace its AI mode.
export function openWorker(
  config: Runtime,
  background: boolean,
  launch: (push: (event: Push) => void, crash: () => void) => Worker,
  push: (event: Push) => void,
  crashed: () => void,
  mode: Connection = "auto",
) {
  let worker: Worker | undefined;
  let release: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let remote: Awaited<ReturnType<typeof dial>> | undefined;
  let closing: Promise<void> | undefined;
  const root = config.dataDir;
  const stop = new AbortController();
  function crash() {
    if (!closing)
      void close()
        .catch(() => {})
        .finally(crashed);
  }
  async function open() {
    const claim = await ownership(root);
    for (let retry = 0; ; retry++) {
      stop.signal.throwIfAborted();
      // During a planned restart, never race the service for the lock. On an
      // unexpected disconnect, give the supervisor a chance to replace it.
      if (mode !== "attach" && (mode !== "reconnect" || retry >= 40)) release = claim();
      if (release) break;
      if (background) throw new ServiceError("engine_in_use");
      try {
        if (mode === "own") throw new ServiceError("engine_unavailable");
        remote = await dial(root, "desktop", { push, disconnected: crash });
        if (
          !remote.snapshot ||
          !remote.background ||
          remote.realAI !== (config.ai.mode === "external")
        )
          throw new ServiceError("host_mode");
        return remote.snapshot;
      } catch (error) {
        if (!(error instanceof ServiceError) || error.code !== "engine_unavailable" || retry >= 100)
          throw error;
        await delay(100, undefined, { signal: stop.signal });
      }
    }
    worker = launch((e) => {
      server?.push(e);
      push(e);
    }, crash);
    const ready = await worker.ready;
    stop.signal.throwIfAborted();
    const current = worker;
    server = await serve(root, {
      background,
      realAI: config.ai.mode === "external",
      allowed: (role) => allowClient(config.organization?.policy, role),
      call: (call, grants) => current.call(call, grants),
      snapshot: () => snapshot(current),
    });
    return ready;
  }
  const ready = open();
  async function finish() {
    stop.abort();
    // An opening utility process needs its close message before it can finish
    // an in-flight probe. Don't wait for ready first.
    const stopped = Promise.allSettled([worker?.close()]);
    try {
      await Promise.allSettled([ready]);
      remote?.close();
      await server?.close();
      const [result] = await stopped;
      if (result?.status === "rejected") throw result.reason;
    } finally {
      release?.();
    }
  }
  function close() {
    closing ??= finish();
    return closing;
  }
  return {
    ready,
    close,
    get attached() {
      return !!remote;
    },
    setNetwork(state: { direct: boolean; idle: boolean }) {
      worker?.setNetwork(state);
    },
    power(state: { battery: boolean; locked: boolean }) {
      worker?.power(state);
    },
    async call(call: Call, grants?: Grants) {
      if (closing) throw new ServiceError("engine_unavailable");
      await ready;
      const target = remote ?? worker;
      if (!target) throw new ServiceError("engine_unavailable");
      return target.call(call, grants);
    },
  };
}
