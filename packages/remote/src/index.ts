import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  homeFingerprint,
  type RemoteApi,
  type RemotePlan,
  type RemoteRoute,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import { createNotices, type NoticeOptions } from "@olivercode/remote-notice";
import { Devices } from "./devices.ts";
import { listen } from "./listener.ts";
import { photos } from "./photos.ts";
import { type Backend, protocol } from "./protocol.ts";
import { cli, type Foreground, failure, type Machine, type Prepared, prepare } from "./routes.ts";

export { createComputers } from "./computers/index.ts";

interface Options extends Backend {
  dataDir: string;
  webDir: string;
  machine?: Machine;
  intervalMs?: number;
  noticeOptions?: NoticeOptions;
}
interface Running {
  config: RemoteRoute;
  route: Prepared;
  listener: Awaited<ReturnType<typeof listen>>;
  process?: Foreground;
  seenAt?: number;
  verifiedAt?: number;
  timer?: NodeJS.Timeout;
  cleanup?: () => void;
}
const ok = { ok: true } as const;
type StopReason = "network_changed" | "tailscale_offline";

export function createRemote(options: Options, bind = listen): Service<typeof RemoteApi> {
  const lifetime = new AbortController();
  const machine = options.machine ?? cli(undefined, lifetime.signal);
  const observers = new Set<Parameters<Service<typeof RemoteApi>["subscribe"]>[0]>();
  let storage: Devices | undefined;
  let active: Running | undefined;
  let notices: ReturnType<typeof createNotices> | undefined;
  function reminders() {
    if (!options.noticeOptions) throw new ServiceError("simulation_only");
    notices ??= createNotices(devices().db, options.noticeOptions, () => devices().list());
    return notices;
  }
  let problem: StopReason | undefined;
  let plan:
    | {
        config: RemoteRoute;
        planId: string;
        basis: string;
        expiresAt: number;
        confirmation?: RemotePlan["confirmation"];
      }
    | undefined;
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
  let lastRequest: string | undefined;
  function changed(stopped?: StopReason) {
    if (closed) return;
    const id = storage?.pending()?.requestId;
    const pairing = id && id !== lastRequest ? true : undefined;
    lastRequest = id;
    for (const observer of observers) observer({ type: "changed", stopped, pairing });
  }
  function devices() {
    if (closed) failure("closed");
    storage ??= new Devices(join(options.dataDir, "devices.sqlite"), changed);
    return storage;
  }
  function preview(config: RemoteRoute) {
    return prepare(config, machine, join(options.dataDir, "remote-tls"));
  }
  function confirmation(network: Prepared["network"]) {
    if (!network || devices().trustedNetwork(network.id, network.profile)) return;
    return network.profile === "public" ? ("public" as const) : ("home" as const);
  }
  async function stop(reason?: StopReason) {
    plan = undefined;
    const was = active;
    active = undefined;
    problem = reason;
    storage?.clear();
    if (was) {
      clearTimeout(was.timer);
      was.cleanup?.();
      await Promise.all([was.listener.close(), was.process?.close(), notices?.idle()]);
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
  async function enable({
    planId,
    confirmation: consent,
  }: Pick<RemotePlan, "planId" | "confirmation">) {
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
    if (pending.confirmation !== consent) failure("confirm_network");
    const config = pending.config;
    const route = await preview(config);
    if (route.blocked) failure(route.blocked);
    if (route.basis !== pending.basis || closed || confirmation(route.network) !== consent)
      failure("stale");
    const notifications = options.noticeOptions ? reminders() : undefined;
    const dispatch = protocol(devices(), { ...options, notices: notifications });
    const identity =
      config.mode === "lan" && !route.tls
        ? { hostId: devices().profile.hostId, secret: devices().homeIdentity() }
        : undefined;
    const listener = await bind(
      route,
      config.port,
      options.webDir,
      async (message, ctrl) => {
        const result = await dispatch(message, ctrl);
        if (result.type === "session" && active?.listener === listener) {
          active.verifiedAt = Date.now();
        }
        return result;
      },
      () => {
        if (active?.listener === listener) {
          active.seenAt = Date.now();
          changed();
        }
      },
      identity,
      identity ? undefined : { hostId: devices().profile.hostId, secret: devices().homeIdentity() },
    ).catch((e) => {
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
      if (route.network && consent) devices().trustNetwork(route.network.id, route.network.profile);
      const library = photos(devices().db);
      const purge = () => {
        library.purge();
        notifications?.prune();
      };
      purge();
      const gc = setInterval(purge, 60 * 60_000);
      gc.unref();
      const stop = new AbortController();
      const off =
        notifications &&
        options.engine.subscribe((e) => {
          if (e.type === "task") void notifications.update(e.task, e.seq, stop.signal);
        });
      running.cleanup = () => {
        stop.abort();
        off?.();
        clearInterval(gc);
      };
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
      async robotStatus() {
        return reminders().robotStatus();
      },
      async robot({ config }) {
        await reminders().robot(config);
        changed();
        return ok;
      },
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
        return (await machine.interfaces()).map((i) => ({
          name: i.name,
          address: i.address,
          private: i.private,
          public: i.public,
          networkId: i.networkId || undefined,
          trusted:
            !!i.networkId &&
            devices().trustedNetwork(
              i.networkId,
              i.public ? "public" : i.private ? "private" : "unclassified",
            ),
        }));
      },
      plan: (config) =>
        serial(async () => {
          if (active || closed) failure("stale");
          plan = undefined;
          const { origin, basis, commands, existing, blocked, network } = await preview(config);
          const planId = randomUUID();
          const required = confirmation(network);
          if (!blocked)
            plan = {
              config,
              planId,
              basis,
              confirmation: required,
              expiresAt: Date.now() + 120000,
            };
          return { origin, commands, existing, blocked, planId, confirmation: required };
        }),
      enable: (input) => serial(() => enable(input)),
      disable: () =>
        serial(async () => {
          await stop();
          return ok;
        }),
      async invite() {
        if (!active) failure("not_running");
        const home = active.config.mode === "lan" && !active.route.tls;
        const invite = devices().issue(active.route.origin, home);
        return {
          ...invite,
          computerUrl: home
            ? invite.url
            : `${invite.url}.${homeFingerprint(devices().homeIdentity())}`,
        };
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
        await notices?.forget(input.deviceId);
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
        const verified = !!r.verifiedAt && r.verifiedAt >= (r.seenAt ?? 0);
        return {
          traceId,
          ok: true,
          stage:
            r.config.mode === "local"
              ? "local"
              : devices().pending()
                ? "pending"
                : verified
                  ? "connected"
                  : r.seenAt
                    ? "visited"
                    : "listening",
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
