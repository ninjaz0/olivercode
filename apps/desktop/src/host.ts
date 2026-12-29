import { join } from "node:path";
import { type EngineEvent, type Response, ServiceError } from "@olivercode/contracts";
import { safeStorage, utilityProcess } from "electron";
import { type Connection, openWorker } from "../../host/src/owner.ts";
import type { BrowserBridge } from "./browser/transport.ts";
import { engineEnvironment, type Runtime } from "./config.ts";
import { type Grants, HostMessage, WorkerMessage } from "./transport.ts";
import { createVault } from "./vault.ts";
import {
  type Call,
  type Push,
  parseCall,
  parseEvent,
  parseResult,
  type Reply,
  secretCall,
} from "./wire.ts";

type Snapshot = Extract<WorkerMessage, { type: "ready" }>;
interface Hooks {
  background?: boolean;
  browser?: BrowserBridge;
  ready(snapshot: Snapshot): void;
  push(event: Push): void;
  reset(): void;
  exit(code: number): void;
  crashed(): void;
}

function launch(
  config: Runtime,
  vault: ReturnType<typeof createVault>,
  hooks: Pick<Hooks, "push" | "crashed" | "exit" | "browser">,
) {
  const child = utilityProcess.fork(join(__dirname, "worker.mjs"), [], {
    serviceName: "OliverCode Engine",
    cwd: config.dataDir,
    stdio: "ignore",
    env: engineEnvironment(config.dataDir),
  });
  const web = new AbortController();
  const ready = Promise.withResolvers<Snapshot>();
  const exited = Promise.withResolvers<number>();
  const pending = new Map<number, PromiseWithResolvers<Reply>>();
  let id = 0;
  let spawned = false;
  let started = false;
  let stopping = false;
  let stopped = false;
  // Do not post before spawn. A cancelled launch needs no private config
  // (which can contain proxy credentials) and must not start any services.
  child.once("spawn", () => {
    spawned = true;
    child.postMessage(stopping ? { type: "close" } : { type: "initialize", config });
  });
  child.on("message", (raw: unknown) => {
    try {
      const message = WorkerMessage.parse(raw);
      switch (message.type) {
        case "webStop":
          hooks.browser?.revoke(message.taskId, message.turnId);
          break;
        case "pictureCall": {
          const reply = (data?: string) => {
            if (!stopping && child.pid)
              child.postMessage({ type: "pictureResult", id: message.id, data });
          };
          if (!started || stopping || !hooks.browser?.picture) reply();
          else
            void hooks.browser
              .picture(message.request, web.signal)
              .then(reply, () => reply())
              .catch(() => {});
          break;
        }
        case "webCall": {
          const respond = (reply?: Awaited<ReturnType<BrowserBridge["call"]>>) => {
            if (!stopping && child.pid)
              child.postMessage({ type: "webResult", id: message.id, reply });
          };
          const { request } = message;
          if (
            !started ||
            stopping ||
            !hooks.browser ||
            ("device" in request && !hooks.browser.device)
          )
            respond();
          else
            void (
              "device" in request
                ? hooks.browser.device?.(request, web.signal)
                : hooks.browser.call(request, web.signal)
            )
              ?.then(respond, () => respond())
              .catch(() => {});
          break;
        }
        case "vault": {
          if (config.ai.mode !== "external" || /^(?:speech|network)\//.test(message.request.name))
            throw new Error("simulation_only");
          const respond = (reply?: Awaited<ReturnType<typeof vault>>) => {
            if (!stopping && child.pid)
              child.postMessage({ type: "vaultResult", id: message.id, reply });
          };
          void vault(message.request)
            .then(respond, () => respond())
            .catch(() => {});
          break;
        }
        case "ready":
          started = true;
          ready.resolve(message);
          break;
        case "reply":
          pending.get(message.id)?.resolve(message.reply);
          pending.delete(message.id);
          break;
        case "push":
          hooks.push(parseEvent(message.push));
          break;
        case "closed":
          stopped = true;
          break;
      }
    } catch {
      // A malformed child must not leave an RPC waiting indefinitely.
      child.kill();
    }
  });
  child.once("exit", (code) => {
    web.abort();
    const error = new ServiceError("engine_unavailable");
    ready.reject(error);
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    exited.resolve(code);
    hooks.exit(code);
    if (!stopping && started) hooks.crashed();
  });
  return {
    ready: ready.promise,
    setNetwork(state: { direct: boolean; idle: boolean }) {
      if (spawned && !stopping) child.postMessage({ type: "network", ...state });
    },
    power(power: { battery: boolean; locked: boolean }) {
      if (started && !stopping) child.postMessage({ type: "power", power });
    },
    async call(raw: Call, grants: Grants = {}) {
      if (!started || stopping || !child.pid) throw new ServiceError("engine_unavailable");
      if (pending.size >= 256) throw new ServiceError("busy");
      const call = parseCall(raw);
      const key = ++id;
      const job = Promise.withResolvers<Reply>();
      pending.set(key, job);
      try {
        child.postMessage(
          HostMessage.parse(
            secretCall(call)
              ? { type: "secret", id: key, call }
              : { type: "call", id: key, call, grants },
          ),
        );
        return parseResult(call, await job.promise);
      } finally {
        pending.delete(key);
      }
    },
    async close() {
      if (!stopping) {
        stopping = true;
        web.abort();
        if (spawned) child.postMessage({ type: "close" });
      }
      if ((await exited.promise) !== 0 || !stopped) throw new ServiceError("close_failed");
    },
  };
}

export class Host {
  private readonly vault: ReturnType<typeof createVault>;
  private config: Runtime;
  private initialLaunch = true;
  private reconnect = false;
  private readonly hooks: Hooks;
  private worker?: ReturnType<typeof openWorker>;
  get attached() {
    return this.worker?.attached ?? false;
  }
  get organization() {
    return this.config.organization;
  }
  private opening?: Promise<void>;
  private seq?: number;
  constructor(config: Runtime, hooks: Hooks) {
    this.config = config;
    this.hooks = hooks;
    this.vault = createVault(config.dataDir, safeStorage);
  }

  setNetwork(state: { direct: boolean; idle: boolean }) {
    if (this.config.network) Object.assign(this.config.network, state);
    this.worker?.setNetwork(state);
  }
  get realAI() {
    return this.config.ai.mode === "external";
  }

  start(config?: Runtime, mode: Connection = this.reconnect ? "reconnect" : "auto") {
    if (config) {
      if (this.worker || this.opening) throw new ServiceError("busy");
      this.config = config;
      // A different database has its own sequence space. Never replay the
      // previous database's cursor against it.
      this.seq = undefined;
    }
    if (this.opening) return this.opening;
    this.reconnect = false;
    const opening = this.connect(mode).catch((error) => {
      if (this.opening === opening) this.opening = undefined;
      throw error;
    });
    this.opening = opening;
    return opening;
  }
  private async connect(mode: Connection) {
    let buffer: Push[] | undefined = [];
    // A replacement worker or mode change never resumes work after a crash.
    const config = { ...this.config, initialLaunch: this.initialLaunch };
    this.initialLaunch = false;
    const worker = openWorker(
      config,
      !!this.hooks.background,
      (push, crashed) =>
        launch(config, this.vault, {
          browser: this.hooks.browser,
          push,
          crashed,
          exit: this.hooks.exit,
        }),
      (push) => {
        if (this.worker !== worker) return;
        if (buffer) buffer.push(push);
        else this.update(push);
      },
      () => {
        if (this.worker !== worker) return;
        this.reconnect = worker.attached;
        this.worker = undefined;
        this.opening = undefined;
        this.hooks.crashed();
      },
      mode,
    );
    this.worker = worker;
    try {
      const snapshot = await worker.ready;
      if (this.worker !== worker) return;
      this.hooks.ready(snapshot);
      // Rebuild the UI's projection with committed events only. Never resend a command.
      this.seq ??= snapshot.seq;
      while (this.seq !== snapshot.seq) {
        const page = (await worker.call({
          service: "engine",
          method: "request",
          input: { type: "events", after: this.seq, limit: 500 },
        })) as Response;
        if (page.type !== "events" || page.resetRequired || !page.events.length) {
          this.seq = snapshot.seq;
          this.hooks.reset();
          break;
        }
        for (const event of page.events) this.update({ service: "engine", event });
        if (this.seq >= snapshot.seq) break;
      }
      for (const push of buffer) this.update(push);
      buffer = undefined;
    } catch (error) {
      // close() detached this worker while it was opening. It owns the
      // close acknowledgement and exit code, including any failure.
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.opening = undefined;
      await worker.close().catch(() => {});
      throw error;
    }
  }
  private update(push: Push) {
    if (push.service === "engine") {
      const event = push.event as EngineEvent;
      if (this.seq !== undefined && event.seq <= this.seq) return;
      this.seq = event.seq;
    }
    this.hooks.push(push);
  }
  power(power: { battery: boolean; locked: boolean }) {
    this.worker?.power(power);
  }
  async call(call: Call, grants?: Grants) {
    const worker = this.worker;
    if (!worker) throw new ServiceError("engine_unavailable");
    await this.opening;
    if (this.worker !== worker) throw new ServiceError("engine_unavailable");
    return worker.call(call, grants);
  }
  async close() {
    const worker = this.worker;
    if (!worker) return;
    this.worker = undefined;
    this.opening = undefined;
    await worker.close();
  }
}
