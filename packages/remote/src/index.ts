import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type RemoteApi,
  type RemoteRoute,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import { Devices } from "./devices.ts";
import { listen } from "./listener.ts";
import { type Backend, protocol } from "./protocol.ts";
import { cli, type Foreground, failure, type Machine, type Prepared, prepare } from "./routes.ts";

interface Options extends Backend {
  dataDir: string;
  webDir: string;
  machine?: Machine;
  intervalMs?: number;
}
interface Running {
  config: RemoteRoute;
  route: Prepared;
  listener: Awaited<ReturnType<typeof listen>>;
  process?: Foreground;
  seenAt?: number;
  timer?: NodeJS.Timeout;
}
const ok = { ok: true } as const;
type StopReason = "network_changed" | "tailscale_offline";

export function createRemote(options: Options): Service<typeof RemoteApi> {
  const lifetime = new AbortController();
  const machine = options.machine ?? cli(undefined, lifetime.signal);
  const observers = new Set<Parameters<Service<typeof RemoteApi>["subscribe"]>[0]>();
  let storage: Devices | undefined;
  let active: Running | undefined;
  let problem: StopReason | undefined;
  let plan: { config: RemoteRoute; planId: string; basis: string; expiresAt: number } | undefined;
  let closed = false;
  let queue = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const running = queue.then(work);
    queue = running.then(
      () => {},
      () => {},
    );
    return running;
  }
  function changed(stopped?: StopReason) {
    if (!closed) for (const observer of observers) observer({ type: "changed", stopped });
  }
  function devices() {
    if (closed) failure("closed");
    storage ??= new Devices(join(options.dataDir, "devices.sqlite"), changed);
    return storage;
  }
  function preview(config: RemoteRoute) {
    return prepare(config, machine, join(options.dataDir, "remote-tls"));
  }
  async function stop(reason?: StopReason) {
    plan = undefined;
    const was = active;
    active = undefined;
    problem = reason;
    storage?.clear();
    if (was) {
      clearTimeout(was.timer);
      await Promise.all([was.listener.close(), was.process?.close()]);
    }
    changed(reason);
  }
  async function valid(r: Running) {
    if (r.process && !r.process.alive()) return false;
    return !r.route.valid || (await r.route.valid().catch(() => false));
  }
  function monitor(r: Running) {
    if (closed || active !== r || !r.route.valid) return;
    r.timer = setTimeout(async () => {
      const safe = await valid(r);
      if (active !== r) return;
      if (safe) monitor(r);
      else
        await serial(async () => {
          if (active === r) await stop(r.process ? "tailscale_offline" : "network_changed");
        });
    }, options.intervalMs ?? 5000);
    r.timer.unref();
  }
  async function enable(planId: string) {
    const pending = plan;
    plan = undefined;
    if (
      closed ||
      active ||
      !pending ||
      pending.planId !== planId ||
      pending.expiresAt <= Date.now()
    )
      failure("stale");
    const config = pending.config;
    const route = await preview(config);
    if (route.blocked) failure(route.blocked);
    if (route.basis !== pending.basis || closed) failure("stale");
    const dispatch = protocol(devices(), options);
    const listener = await listen(route, config.port, options.webDir, dispatch, () => {
      if (active?.listener === listener) {
        active.seenAt = Date.now();
        changed();
      }
    }).catch((e) => {
      if (e instanceof ServiceError) throw e;
      return failure(route.tls ? "certificate_invalid" : "listen_failed");
    });
    const running: Running = { route, config, listener };
    try {
      if (!(await listener.check())) failure(route.tls ? "certificate_invalid" : "listen_failed");
      if (closed) failure("closed");
      if (route.start) running.process = await route.start(lifetime.signal);
      if (!(await valid(running)))
        failure(running.process ? "tailscale_offline" : "network_changed");
      if (closed) failure("closed");
      active = running;
      problem = undefined;
      listener.activate();
      monitor(running);
      changed();
      return ok;
    } catch (e) {
      await Promise.all([listener.close(), running.process?.close()]);
      throw e;
    }
  }
  return {
    handlers: {
      async status() {
        const d = devices();
        return {
          ...d.profile,
          route: active?.config,
          origin: active?.route.origin,
          seenAt: active?.seenAt,
          problem,
          pending: d.pending(),
          devices: d.list(),
        };
      },
      async rename(input) {
        devices().rename(input);
        changed();
        return ok;
      },
      async interfaces() {
        return (await machine.interfaces()).map(({ name, address, private: trusted }) => ({
          name,
          address,
          private: trusted,
        }));
      },
      plan: (config) =>
        serial(async () => {
          if (active || closed) failure("stale");
          plan = undefined;
          const { origin, basis, commands, existing, blocked } = await preview(config);
          const planId = randomUUID();
          if (!blocked) plan = { config, planId, basis, expiresAt: Date.now() + 120000 };
          return { origin, commands, existing, blocked, planId };
        }),
      enable: (input) => serial(() => enable(input.planId)),
      disable: () =>
        serial(async () => {
          await stop();
          return ok;
        }),
      async invite() {
        if (!active) failure("not_running");
        return devices().issue(active.route.origin);
      },
      async cancel() {
        devices().cancel();
        return ok;
      },
      async decide(input) {
        devices().decide(input);
        return ok;
      },
      async narrow(input) {
        devices().narrow(input);
        return ok;
      },
      async revoke(input) {
        devices().revoke(input.deviceId);
        return ok;
      },
      async check() {
        const traceId = randomUUID();
        const r = active;
        if (!r) return { traceId, ok: false, stage: "off" };
        const safe = await valid(r);
        if (!safe || active !== r) {
          const stage = r.process ? "tailscale_offline" : "network_changed";
          if (active === r)
            await serial(async () => {
              if (active === r) await stop(stage);
            });
          return { traceId, ok: false, stage };
        }
        if (!(await r.listener.check()) || active !== r)
          return { traceId, ok: false, stage: "listen_failed" };
        const recent = !!r.seenAt && Date.now() - r.seenAt < 60_000;
        return {
          traceId,
          ok: true,
          stage: r.config.mode === "local" ? "local" : recent ? "reached" : "listening",
          seenAt: r.seenAt,
        };
      },
    },
    subscribe(fn) {
      observers.add(fn);
      return () => observers.delete(fn);
    },
    async close() {
      closed = true;
      lifetime.abort();
      observers.clear();
      await serial(() => stop());
      if (storage?.db.isOpen) storage.db.close();
    },
  };
}
