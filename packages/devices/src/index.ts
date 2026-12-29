import { randomUUID } from "node:crypto";
import {
  type DeviceApi,
  type DeviceCheck,
  type DeviceInfo,
  type DeviceSession,
  type DeviceSettings,
  type Handlers,
  ServiceError,
} from "@olivercode/contracts";
import { android } from "./android.ts";
import { control, type View } from "./control.ts";
import { type Connection, type Discovery, sizeOf, type Target } from "./host.ts";
import { ios } from "./ios.ts";
import { findTools, type Tools } from "./tools.ts";

export type { DevicePool, PairedDeviceHost, RemoteView } from "./sources.ts";

export async function discover(tools: Tools, signal: AbortSignal): Promise<Discovery> {
  const check: DeviceCheck = {
    sdk: tools.sdk,
    tools: tools.tools,
    acceleration: "unknown",
    mac: tools.platform === "darwin",
    runtimes: [],
    devices: [],
    problems: [],
  };
  const [androidTargets, iosTargets] = await Promise.all([
    android(tools, check, signal),
    ios(tools, check, signal),
  ]);
  const targets = [...androidTargets, ...iosTargets];
  check.devices = targets.map((t) => t.info);
  return { check, targets };
}

export interface DeviceOptions {
  settings(): DeviceSettings;
  notify(taskId: string): void;
  inspect?(signal: AbortSignal): Promise<Discovery>;
  thumbnail?(png: Buffer): string;
  confirm?(
    info: DeviceInfo,
    signal: AbortSignal,
    app?: string,
  ): Promise<"view" | "allow" | "cancel">;
}
type Ticket = { taskId: string; sessionId: string };
function deny(code = "device_expired"): never {
  throw new ServiceError(code);
}
export function createDevices(options: DeviceOptions) {
  let lifetime = new AbortController();
  const views = new Map<string, View>();
  let targets = new Map<string, Target>();
  let checking: Promise<DeviceCheck> | undefined;
  function check() {
    const { signal } = lifetime;
    checking ??= (async () => {
      const result = await (options.inspect
        ? options.inspect(signal)
        : findTools().then((t) => discover(t, signal)));
      signal.throwIfAborted();
      targets = new Map(result.targets.map((t) => [t.info.deviceId, t]));
      return result.check;
    })().finally(() => {
      if (!signal.aborted) checking = undefined;
    });
    return checking;
  }
  function lookup({ taskId, sessionId }: Ticket) {
    const v = views.get(sessionId);
    if (!v || v.session.taskId !== taskId || !options.settings().enabled) deny();
    return v;
  }
  function discard(v: View) {
    views.delete(v.session.sessionId);
    v.stop.abort();
  }
  function drop(v: View) {
    discard(v);
    agent.take(v);
  }
  function reset(taskId?: string) {
    agent.revoke(taskId);
    for (const pending of confirming.values())
      if (!taskId || pending.taskId === taskId) pending.stop.abort();
    for (const v of views.values()) if (!taskId || v.session.taskId === taskId) drop(v);
    if (!taskId) {
      lifetime.abort();
      lifetime = new AbortController();
      checking = undefined;
      targets.clear();
    }
  }

  const confirming = new Map<string, { taskId: string; stop: AbortController }>();
  async function health(v: View, connection: Connection) {
    if (v.fault) throw v.fault;
    if (!v.session.device.physical) return;
    try {
      if (!connection.battery) deny("device_battery");
      return await connection.battery(v.stop.signal);
    } catch (e) {
      v.fault = e instanceof ServiceError ? e : new ServiceError("device_expired");
      agent.take(v);
      throw v.fault;
    }
  }
  const enabled = () => options.settings().enabled && options.settings().agent;
  const agent = control({
    health,
    enabled,
    check,
    views,
    thumbnail: options.thumbnail,
    notify: options.notify,
    discard,
    open: async (taskId, deviceId) => {
      const v = lookup(await handlers.deviceOpen({ taskId, deviceId }));
      v.background = true;
      return v;
    },
  });
  const handlers: Handlers<typeof DeviceApi> = {
    ...agent.methods,
    deviceCheck: check,
    async deviceSessions({ taskId }) {
      return [...views.values()].map((v) => v.session).filter((s) => s.taskId === taskId);
    },
    async deviceOpen({ taskId, deviceId }) {
      if (!options.settings().enabled) deny("device_disabled");
      const target = targets.get(deviceId);
      if (!target) deny();
      for (const v of views.values()) {
        if (v.session.device.deviceId !== deviceId) continue;
        if (v.session.taskId === taskId) return v.session;
        deny("device_busy");
      }
      const stop = new AbortController();
      let readOnly = false;
      if (target.info.physical) {
        if (target.info.state !== "running") deny("device_debug");
        if (confirming.has(deviceId)) deny("device_busy");
        confirming.set(deviceId, { taskId, stop });
        try {
          const answer = await options.confirm?.(target.info, stop.signal);
          if (!answer || answer === "cancel" || stop.signal.aborted || !options.settings().enabled)
            deny("device_cancel");
          readOnly = answer === "view";
        } finally {
          confirming.delete(deviceId);
        }
      }
      const session: DeviceSession = {
        taskId,
        sessionId: randomUUID(),
        device: readOnly ? { ...target.info, features: [] } : target.info,
        agent: !target.info.physical && agent.claim(taskId, deviceId),
        controlled: false,
      };
      const ready = target.connect(options.settings().gpu, stop.signal).then((connection) => {
        stop.signal.throwIfAborted();
        session.device.state = "running";
        session.device.system = target.info.system;
        options.notify(taskId);
        return connection;
      });
      // A view can be dismissed before the first frame is requested.
      void ready.catch(() => {});
      views.set(session.sessionId, { session, stop, ready });
      return session;
    },
    async deviceFrame(ticket) {
      const v = lookup(ticket);
      v.background = false;
      if (v.reading) deny("device_busy");
      v.reading = true;
      try {
        const connection = await v.ready;
        const battery = await health(v, connection);
        if (
          v.app &&
          connection.foreground &&
          (await connection.foreground(v.stop.signal).catch(() => undefined)) !== v.app
        )
          agent.take(v);
        const bytes = await connection.screenshot(v.stop.signal);
        lookup(ticket);
        const size = sizeOf(bytes);
        v.size = size;
        return { ...size, battery, png: bytes.toString("base64") };
      } finally {
        v.reading = false;
      }
    },
    async deviceAct(ticket) {
      const v = lookup(ticket);
      if (v.session.controlled || (v.session.device.physical && v.session.agent)) agent.take(v);
      if (v.writing) deny("device_busy");
      v.writing = true;
      try {
        const conn = await v.ready;
        await health(v, conn);
        const op = ticket.operation;
        if (!v.session.device.features.includes(op.action)) deny("device_unsupported");
        const text = await conn.act(op, v.size, v.stop.signal);
        lookup(ticket);
        if (op.action === "rotate" || op.action === "fold") v.size = undefined;
        return { text };
      } finally {
        v.writing = false;
      }
    },
    async deviceClose(ticket) {
      const v = lookup(ticket);
      if (ticket.detach && !ticket.powerOff && !v.session.device.physical && v.session.agent) {
        agent.detach(v);
        return { ok: true };
      }
      if (ticket.powerOff) {
        if (v.session.controlled) agent.take(v);
        const conn = await v.ready;
        if (!conn.powerOff || v.session.device.physical) deny("device_unsupported");
        await conn.powerOff(v.stop.signal);
      }
      drop(v);
      return { ok: true };
    },
    async deviceAgent(ticket) {
      const v = lookup(ticket);
      if (!ticket.allow) agent.take(v);
      else {
        if (!enabled()) deny("device_disabled");
        if (v.session.device.physical) {
          if (v.authorizing) deny("device_busy");
          if (!v.session.device.features.includes("tap")) deny("device_view");
          const prompt = new AbortController();
          v.authorizing = prompt;
          try {
            const conn = await v.ready;
            await health(v, conn);
            if (!conn.foreground) deny("device_app");
            const app = await conn.foreground(prompt.signal);
            if (!app || /^(?:android$|com.android.systemui$|com.android.launcher)/.test(app))
              deny("device_app");
            if ((await options.confirm?.(v.session.device, prompt.signal, app)) !== "allow")
              deny("device_cancel");
            await health(v, conn);
            if (
              prompt.signal.aborted ||
              !enabled() ||
              (await conn.foreground(prompt.signal)) !== app
            )
              deny("device_app");
            lookup(ticket);
            v.app = app;
          } finally {
            v.authorizing = undefined;
          }
        }
        v.session.agent = true;
        v.taken = undefined;
        v.allowedTurn = undefined;
        options.notify(ticket.taskId);
      }
      return { ok: true };
    },
  };
  return { handlers, reset, call: agent.call, revoke: agent.revoke };
}
