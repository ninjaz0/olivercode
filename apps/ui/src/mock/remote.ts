import {
  type AppClient,
  PAIR_LIFETIME,
  REMOTE_PORT,
  type RemoteRoute,
  type RemoteStatus,
  ServiceError,
} from "@olivercode/contracts";

export function remoteMock(params: URLSearchParams): AppClient["remote"] {
  const listeners = new Set<Parameters<AppClient["remote"]["subscribe"]>[0]>();
  const enabled = params.get("scene") === "pair" || params.has("paired");
  const state: RemoteStatus = {
    hostId: crypto.randomUUID(),
    name: "家里的电脑",
    icon: "desktop",
    origin: enabled ? "https://home.example.invalid" : undefined,
    route: enabled ? { port: REMOTE_PORT, mode: "tailscale" } : undefined,
    devices: enabled
      ? [
          {
            deviceId: crypto.randomUUID(),
            kind: "phone",
            name: "我的 iPhone",
            revision: 1,
            pairedAt: Date.now() - 86400000,
            lastUsed: Date.now() - 5000,
            permissions: ["progress", "details"],
          },
        ]
      : [],
  };
  const emit = () => {
    for (const l of listeners) l({ type: "changed" });
    return { ok: true as const };
  };
  let plan: { planId: string; config: RemoteRoute; origin: string } | undefined;
  let timer: number | undefined;
  function cancel() {
    clearTimeout(timer);
    state.pending = undefined;
    return emit();
  }
  return {
    async status() {
      return structuredClone(state);
    },
    async interfaces() {
      return [{ name: "家里的无线网络", address: "192.168.1.10", private: true }];
    },
    async rename(input) {
      Object.assign(state, input);
      return emit();
    },
    async plan(config) {
      const { mode, port } = config;
      const origin =
        mode === "tailscale"
          ? "https://home.example.invalid"
          : mode === "local"
            ? `http://127.0.0.1:${port}`
            : `https://${config.domain}:${port}`;
      const planId = crypto.randomUUID();
      plan = { config, origin, planId };
      return {
        planId,
        origin,
        commands:
          mode === "tailscale" ? [`tailscale serve --https=443 http://127.0.0.1:${port}`] : [],
        existing: [],
        blocked: params.has("busyPort") ? "serve_busy" : undefined,
      };
    },
    async enable({ planId }) {
      if (plan?.planId !== planId) throw new ServiceError("stale");
      state.origin = plan.origin;
      state.route = plan.config;
      return emit();
    },
    async disable() {
      state.origin = undefined;
      state.route = undefined;
      return cancel();
    },
    async check() {
      return {
        stage: state.route?.mode === "local" ? "local" : "listening",
        ok: true,
        traceId: crypto.randomUUID(),
      };
    },
    async invite() {
      clearTimeout(timer);
      const expiresAt = Date.now() + PAIR_LIFETIME;
      if (params.has("scan"))
        timer = window.setTimeout(() => {
          state.pending = {
            requestId: crypto.randomUUID(),
            name: "小林的 iPhone",
            digits: "4821",
            expiresAt,
            kind: "phone",
          };
          emit();
        }, 1800);
      return { url: `${state.origin}/#pair=${state.hostId}.${"x".repeat(43)}`, expiresAt };
    },
    async cancel() {
      return cancel();
    },
    async decide({ allow, permissions, taskIds }) {
      if (state.pending && allow)
        state.devices.push({
          deviceId: crypto.randomUUID(),
          name: state.pending.name,
          kind: state.pending.kind,
          pairedAt: Date.now(),
          lastUsed: Date.now(),
          permissions,
          taskIds,
          revision: 1,
        });
      return cancel();
    },
    async narrow({ deviceId, permissions, taskIds }) {
      const d = state.devices.find((d) => d.deviceId === deviceId);
      if (d) {
        d.permissions = permissions;
        d.taskIds = taskIds;
        d.revision++;
      }
      return emit();
    },
    async revoke({ deviceId }) {
      state.devices = state.devices.filter((d) => d.deviceId !== deviceId);
      return emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
