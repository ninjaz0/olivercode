import { randomUUID } from "node:crypto";
import {
  type BrowserReply,
  credential,
  type DeviceApi,
  type DeviceCheck,
  type DevicePrompt,
  type DeviceRequest,
  type DeviceSession,
  type Handlers,
  ServiceError,
} from "@olivercode/contracts";
import { type Connection, type Size, sizeOf } from "./host.ts";

type Scope = { taskId: string; turnId: string };
type Decision = "once" | "task" | "deny";
type Question = { prompt: DevicePrompt; finish: (value: Decision) => void };
type Lease = { id: string; turnId: string; stop: AbortController; size?: Size };
export interface View {
  session: DeviceSession;
  stop: AbortController;
  ready: Promise<Connection>;
  size?: Size;
  background?: boolean;
  reading?: boolean;
  writing?: boolean;
  lease?: Lease;
  allowedTurn?: string;
  taken?: string;
  fault?: ServiceError;
  app?: string;
  authorizing?: AbortController;
}
type Host = {
  enabled(): boolean;
  health(v: View, c: Connection): Promise<number | undefined>;
  notify(taskId: string): void;
  check(): Promise<DeviceCheck>;
  views: Map<string, View>;
  open(taskId: string, deviceId: string): Promise<View>;
  discard(v: View): void;
  thumbnail?(png: Buffer): string;
};

const error = (error: NonNullable<BrowserReply["error"]>): BrowserReply => ({
  error,
  untrusted: "",
});
function reply(value: unknown): BrowserReply {
  if (Array.isArray(value)) {
    // Never cut a device ID or a JSON object in half at the message boundary.
    const items: string[] = [];
    let length = 2;
    let bytes = 4;
    for (const device of value) {
      const item = JSON.stringify(device);
      length += item.length + 1;
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (length > 20000 || bytes > 25500) break;
      items.push(item);
    }
    return { untrusted: `[${items.join(",")}]` };
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  // Count JSON escapes too. Keep the most recent end of long log output.
  let untrusted = text.slice(-20000);
  while (Buffer.byteLength(JSON.stringify(untrusted)) > 25500) untrusted = untrusted.slice(500);
  return { untrusted };
}
export function control(host: Host) {
  const waiting = new Map<string, Question>();
  const opening = new Map<string, { stop: AbortController; turnId: string; deviceId: string }>();
  const rejected = new Map<string, string>();
  // Only task-wide simulator consent survives detaching the last view.
  const grants = new Map<string, string>();
  function claim(taskId: string, deviceId: string) {
    const owner = grants.get(deviceId);
    grants.delete(deviceId);
    return host.enabled() && owner === taskId;
  }
  const find = (id: string) =>
    [...host.views.values()].find((v) => v.session.device.deviceId === id);
  function question(data: Omit<DevicePrompt, "id">, signal: AbortSignal) {
    signal.throwIfAborted();
    const prompt = { ...data, id: randomUUID() };
    return new Promise<Decision>((resolve) => {
      const cancel = () => finish("deny");
      const timer = setTimeout(cancel, 600_000).unref();
      function finish(value: Decision) {
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        waiting.delete(data.taskId);
        resolve(value);
        host.notify(data.taskId);
      }
      signal.addEventListener("abort", cancel, { once: true });
      waiting.set(data.taskId, { prompt, finish });
      host.notify(data.taskId);
    });
  }

  function release(v: View, forget = true) {
    v.authorizing?.abort();
    v.lease?.stop.abort();
    v.lease = undefined;
    v.session.controlled = false;
    if (forget || v.allowedTurn || v.session.device.physical) {
      v.app = undefined;
      v.allowedTurn = undefined;
      v.session.agent = false;
    }
    if (v.background) {
      if (v.session.agent) grants.set(v.session.device.deviceId, v.session.taskId);
      host.discard(v);
    }
    host.notify(v.session.taskId);
  }
  function detach(v: View) {
    v.background = true;
    if (!v.lease) release(v, false);
  }
  function take(v: View) {
    const pending = opening.get(v.session.taskId);
    if (pending?.deviceId === v.session.device.deviceId) pending.stop.abort();
    v.taken = v.lease?.turnId ?? pending?.turnId ?? v.taken;
    if (v.taken) rejected.set(v.session.taskId, v.taken);
    release(v);
  }
  function revoke(taskId?: string, turnId?: string) {
    if (!turnId)
      for (const [deviceId, task] of grants)
        if (!taskId || taskId === task) grants.delete(deviceId);
    for (const [id, p] of opening)
      if ((!taskId || taskId === id) && (!turnId || p.turnId === turnId)) p.stop.abort();
    for (const [id, turn] of rejected)
      if ((!taskId || taskId === id) && (!turnId || turnId === turn)) rejected.delete(id);
    for (const v of host.views.values()) {
      if (taskId && v.session.taskId !== taskId) continue;
      if (!turnId || v.lease?.turnId === turnId) release(v, !turnId);
    }
  }

  const methods: Pick<Handlers<typeof DeviceApi>, "deviceAnswer" | "devicePending"> = {
    async devicePending({ taskId }) {
      return { prompt: waiting.get(taskId)?.prompt };
    },
    async deviceAnswer({ taskId, turnId, id, decision }) {
      const q = waiting.get(taskId);
      if (!q || q.prompt.turnId !== turnId || q.prompt.id !== id || !host.enabled())
        throw new ServiceError("device_expired");
      q.finish(decision);
      return { ok: true };
    },
  };
  async function acquire({ taskId, turnId }: Scope, deviceId: string, signal: AbortSignal) {
    if (opening.has(taskId)) return error("limit");
    const ticket = { turnId, deviceId, stop: new AbortController() };
    opening.set(taskId, ticket);
    const cancel = AbortSignal.any([signal, ticket.stop.signal]);
    const check = () => {
      if (cancel.aborted || !host.enabled()) throw new ServiceError("device_expired");
    };
    let v = find(deviceId);
    let acquired: Lease | undefined;
    try {
      if (v && v.session.taskId !== taskId) return error("denied");
      if (v?.taken === turnId && !v.session.agent) return error("taken");
      const device =
        v?.session.device ?? (await host.check()).devices.find((d) => d.deviceId === deviceId);
      check();
      if (!device || (device.physical && !v?.session.agent)) return error("denied");
      if (!v?.session.agent) {
        if (rejected.get(taskId) === turnId) return error("taken");
        const decision =
          grants.get(deviceId) === taskId
            ? "task"
            : await question({ taskId, turnId, device }, cancel);
        check();
        if (decision === "deny") {
          rejected.set(taskId, turnId);
          return error("denied");
        }
        if (find(deviceId) !== v) return error("taken");
        v ??= await host.open(taskId, deviceId);
        check();
        v.session.agent = true;
        v.allowedTurn = decision === "once" ? turnId : undefined;
      }
      if (!v || v.stop.signal.aborted || (v.allowedTurn && v.allowedTurn !== turnId))
        return error("denied");
      if (v.lease && v.lease.turnId !== turnId) return error("limit");
      const lease = v.lease ?? { id: randomUUID(), turnId, stop: new AbortController() };
      acquired = lease;
      v.lease = lease;
      v.session.controlled = true;
      host.notify(taskId);
      const conn = await v.ready;
      check();
      if (v.lease !== lease) return error("taken");
      await host.health(v, conn);
      check();
      if (v.lease !== lease) return error("taken");
      return reply({
        sessionId: lease.id,
        system: device.system,
        features: device.features.filter((f) =>
          ["tap", "swipe", "input", "key", "tree", "logs"].includes(f),
        ),
      });
    } catch (e) {
      if (v && ((acquired && v.lease === acquired) || (!v.lease && v.background))) release(v);
      throw e;
    } finally {
      opening.delete(taskId);
    }
  }
  async function call(request: DeviceRequest, signal: AbortSignal): Promise<BrowserReply> {
    if (signal.aborted || !host.enabled()) return error("denied");
    const { device, taskId, turnId } = request;
    try {
      if (device.name === "device_list") {
        const { devices } = await host.check();
        if (signal.aborted || !host.enabled()) return error("denied");
        return reply(
          devices
            .filter((d) => !d.physical || find(d.deviceId)?.session.taskId === taskId)
            .filter((d) => !credential.test(d.name) && !credential.test(d.deviceId))
            .map(({ deviceId, name, system, state, physical }) => ({
              deviceId,
              name,
              system,
              state,
              physical,
            })),
        );
      }
      if (device.name === "device_open")
        return await acquire(request, device.args.deviceId, signal);
      const v = [...host.views.values()].find((v) => v.lease?.id === device.args.sessionId);
      const lease = v?.lease;
      if (
        !v ||
        !lease ||
        v.session.taskId !== taskId ||
        lease.turnId !== turnId ||
        !v.session.agent
      )
        return error("taken");
      if (device.name === "device_close") {
        release(v, false);
        return reply({ closed: true });
      }
      if (v.writing) return error("limit");
      const stop = AbortSignal.any([signal, lease.stop.signal, v.stop.signal]);
      const current = () => {
        if (stop.aborted || v.lease !== lease || !host.enabled())
          throw new ServiceError("device_expired");
      };
      v.writing = true;
      try {
        const conn = await v.ready;
        const guard = async () => {
          current();
          if (!v.session.device.physical) return;
          await host.health(v, conn);
          current();
          if (
            !v.app ||
            !conn.foreground ||
            (await conn.foreground(stop).catch(() => undefined)) !== v.app
          ) {
            take(v);
            throw new ServiceError("device_expired");
          }
          current();
        };
        await guard();
        if (device.name === "device_screenshot") {
          if (!host.thumbnail) return error("failed");
          const bytes = await conn.screenshot(stop);
          current();
          await guard();
          lease.size = sizeOf(bytes);
          return { jpeg: host.thumbnail(bytes), untrusted: JSON.stringify(lease.size) };
        }
        const op = device.args.operation;
        if (v.session.device.physical && op.action === "key" && ["home", "recent"].includes(op.key))
          return error("denied");
        if (!v.session.device.features.includes(op.action)) return error("failed");
        if (op.action === "input" && credential.test(op.text)) return error("denied");
        if (op.action === "tap" || op.action === "swipe") {
          if (!lease.size) return error("changed");
          const size = sizeOf(await conn.screenshot(stop));
          current();
          if (size.width !== lease.size.width || size.height !== lease.size.height)
            return error("changed");
        }
        if (op.action === "tap" || op.action === "swipe") await guard();
        const result = await conn.act(op, lease.size, stop);
        await guard();
        current();
        return reply(result ?? { ok: true });
      } finally {
        v.writing = false;
      }
    } catch (e) {
      if (signal.aborted || (e instanceof ServiceError && e.code === "device_expired"))
        return error("taken");
      return error("failed");
    }
  }
  return { call, methods, take, revoke, claim, detach };
}
