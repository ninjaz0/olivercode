import {
  type Client,
  type InstallProgress,
  ServiceError,
  SetupAgent,
  type SetupApi,
  type SetupModel,
  type UpdatePreferences,
} from "@olivercode/contracts";
import { directory, prefix } from "../../../../packages/setup/src/directory.ts";
import { validateArgs, validateVariables } from "../../../../packages/setup/src/policy.ts";
import { distributions } from "../../../../packages/setup/src/registry.ts";
import type { MockEngine } from "./engine.ts";

const presets = [
  ["codex", "Codex", "0.180.0", "https://chatgpt.com/codex/install"],
  ["claude", "Claude Code", "2.1.346", "https://claude.ai/install"],
  ["anti", "Antigravity", "1.5.22", "https://antigravity.google/cli/install"],
  ["buddy", "WorkBuddy", "2.1.0", "https://www.codebuddy.cn/cli/install"],
  ["trae", "Trae", "2.0.0", "https://trae.cn/trae-cli/install"],
] as const;
const folders = [
  ["咖啡店网站", "codex", 12, true],
  ["发票", "claude", 7, true],
  ["公司官网", "claude", 5, true],
  ["练习", "codex", 2, false],
] as const;
const ok = { ok: true } as const;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type SetupClient = Client<typeof SetupApi>;

// The browser demo retains variable names only, even while editing a fake install.
export function setupMock(engine?: MockEngine): SetupClient {
  const query = new URLSearchParams(globalThis.location?.search);
  const mac = query.get("os") === "mac";
  const welcome = query.get("scene") === "welcome";
  const file = (id: string) =>
    mac ? `/usr/local/bin/${id}` : `C:\\Users\\你\\AppData\\Local\\OliverCode\\ai\\${id}.exe`;
  const platform = mac ? "darwin-aarch64" : "windows-x86_64";
  const fromRegistry = (id: string, version?: string) => {
    const item = directory(platform, "registry").items.find(
      (i) => i.sourceId === id && i.action === "install",
    );
    if (!version || !item) return item;
    const pin = distributions(id.slice(prefix.length), platform).find((p) => p.version === version);
    if (!pin) throw new ServiceError("no_installer");
    return {
      ...item,
      version,
      integrity: pin.sha256,
      source: pin.source,
      command: [pin.file, ...pin.args].join(" "),
    };
  };
  const plans = new Map<string, { agentId: string; version?: string }>();
  let updates: UpdatePreferences = { notify: false, minutes: 30 };
  const models = (names: readonly string[]): SetupModel[] =>
    names.map((name) => ({
      id: name.toLowerCase().replaceAll(" ", "-"),
      name,
      source: "local",
      verification: "reported",
      checkedAt: Date.now(),
    }));
  const agents = new Map<string, SetupAgent>();
  const listeners = new Set<Parameters<SetupClient["subscribe"]>[0]>();
  const runs = new Map<string, InstallProgress>();
  for (const [i, [agentId, name, version]] of presets.entries()) {
    const ready = i < 2 || (i === 2 && !welcome);
    agents.set(
      agentId,
      SetupAgent.parse({
        agentId,
        name,
        source: "builtin",
        enabled: true,
        driverId: agentId,
        canIsolate: i < 2,
        loginScope: "shared",
        loginGroupId: agentId,
        argumentTarget: i < 2 ? "adapter" : "cli",
        configDir: i < 2 ? (mac ? `~/.${agentId}` : `C:\\Users\\你\\.${agentId}`) : undefined,
        models: ready
          ? models(
              i === 0
                ? ["GPT-6.3 Astra", "GPT-6.1 Sol"]
                : i === 1
                  ? ["Opus 5.6", "Sonnet 5.5", "Haiku 5.5"]
                  : ["Gemini 4 Neon"],
            )
          : [],
        terminalLogin: agentId === "claude",
        state: ready ? "ready" : "missing",
        version: ready ? version : undefined,
        path: ready ? file(agentId) : undefined,
        args:
          agentId === "anti"
            ? ["acp"]
            : agentId === "buddy"
              ? ["--acp"]
              : agentId === "trae"
                ? ["acp", "serve"]
                : [],
        minimumVersion: i === 0 ? "0.166.0" : i === 1 ? "2.1.327" : undefined,
      }),
    );
  }
  const imported = new Set<string>();
  const items = folders.map(([name, agentId, conversations, suggested], i) => ({
    importId: String(i),
    agentId,
    projectDir: mac ? `/项目/${name}` : `D:\\${name}`,
    conversations,
    suggested,
    lastAt: Date.now() - i * 86400000,
  }));
  const get = (id: string) => {
    const agent = agents.get(id);
    if (!agent) throw new ServiceError("unknown_agent");
    return agent;
  };
  const emit = (event: Parameters<Parameters<SetupClient["subscribe"]>[0]>[0]) => {
    for (const listener of listeners) listener(structuredClone(event));
  };
  const save = (agent: SetupAgent) => {
    agents.set(agent.agentId, agent);
    engine?.setupAgent(agent);
    emit({ type: "agent", agent });
    return structuredClone(agent);
  };
  const status = async () =>
    structuredClone({ agents: [...agents.values()], installs: [...runs.values()], updates });
  return {
    status,
    policy: async () => ({}),
    refresh: status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async catalog({ source, query }) {
      return directory(platform, source, query);
    },
    async addAccount({ driverId, name, shareWith }) {
      const vendor = directory(platform, "vendors").items.find((i) => i.sourceId === driverId);
      const base = [...agents.values()].find((a) => a.driverId === driverId);
      if (!base && !vendor?.command) throw new ServiceError("unknown_agent");
      if (base && !shareWith && !base.canIsolate) throw new ServiceError("shared_login");
      const shared = shareWith ? get(shareWith) : undefined;
      if (shared && shared.driverId !== driverId) throw new ServiceError("login_mismatch");
      const agentId = `instance-${crypto.randomUUID()}`;
      const group = shared?.loginGroupId ?? (base ? agentId : driverId);
      return save(
        SetupAgent.parse({
          agentId,
          driverId,
          name,
          source: "builtin",
          enabled: true,
          state: "ready",
          version: base?.version ?? "1.0.0",
          path: base?.path ?? file(driverId),
          args: driverId === "pi" ? [] : (base?.args ?? vendor?.command?.split(" ").slice(1)),
          argumentTarget: base?.argumentTarget ?? "cli",
          removable: true,
          loginGroupId: group,
          loginScope: group === driverId ? "shared" : "separate",
          canIsolate: !!base?.canIsolate || driverId === "pi",
          configDir: shared?.configDir ?? (base?.canIsolate ? `profiles/${group}` : undefined),
          terminalLogin: base?.terminalLogin ?? true,
          models: [],
        }),
      );
    },
    async loginImpact({ agentId }) {
      const current = get(agentId);
      const agentIds = [...agents.values()]
        .filter(
          (a) =>
            a.loginGroupId === current.loginGroupId ||
            a.loginScope === "unknown" ||
            current.loginScope === "unknown",
        )
        .map((a) => a.agentId);
      const reply = await engine?.request({ type: "tasks" });
      const tasks =
        reply?.type === "tasks"
          ? reply.tasks
              .filter((t) => agentIds.includes(t.agentId))
              .map((t) => ({
                title: t.title,
                taskId: t.taskId,
                busy: ["running", "queued", "awaiting_approval", "awaiting_answer"].includes(
                  t.state,
                ),
              }))
          : [];
      return { agentIds, tasks };
    },
    async testModel({ agentId, modelId }) {
      const a = get(agentId);
      if (!a.models?.some((m) => m.id === modelId) || modelId === "invalid")
        throw new ServiceError("unverified_model");
      return save({
        ...a,
        models: a.models?.map((m) =>
          m.id === modelId ? { ...m, verification: "selected", checkedAt: Date.now() } : m,
        ),
      });
    },
    async checkUpdates({ agentId }) {
      for (const a of agents.values()) {
        if ((agentId && a.agentId !== agentId) || !a.enabled || !a.version) continue;
        const own = a.driverId === "codex" && !a.pathChosen;
        const latestVersion = own ? "0.181.0" : (a.registryVersions?.[0] ?? a.version);
        const available = latestVersion !== a.version;
        save({
          ...a,
          latestVersion,
          update: {
            checkedAt: Date.now(),
            owner: own ? "vendor" : a.registryVersions ? "registry" : "unknown",
            state: available ? "available" : "current",
            canUpdate: (own || !!a.registryVersions) && available,
            command: own
              ? mac
                ? "/bin/sh ./install.sh"
                : "powershell.exe -NoProfile -File .\\install.ps1"
              : undefined,
          },
        });
      }
      return status();
    },
    async updatePreferences(input) {
      updates = { ...input };
      return { ...updates };
    },
    async installPlan({ agentId, version }) {
      const planId = crypto.randomUUID();
      plans.set(planId, { agentId, version });
      const pin = fromRegistry(agentId, version);
      if (pin?.source)
        return {
          planId,
          name: pin.name,
          source: pin.source,
          integrity: pin.integrity,
          version: pin.version,
          platform: pin.platform,
          command: "下载并核对 SHA-256",
          launch: pin.command,
        };
      const item = presets.find((p) => p[0] === get(agentId).driverId);
      if (!item) throw new ServiceError("no_installer");
      const shell = agentId === "codex" || agentId === "trae" ? "sh" : "bash";
      return {
        planId,
        name: get(agentId).name,
        version: get(agentId).latestVersion,
        source: item[3] + (mac ? ".sh" : ".ps1"),
        command: mac
          ? `/bin/${shell} ./install.sh`
          : 'powershell.exe -NoProfile -NonInteractive -Command "Get-Content -LiteralPath .\\install.ps1 -Encoding UTF8 -Raw | Invoke-Expression"',
      };
    },
    async install({ agentId, runId, planId }) {
      if (!planId || plans.get(planId)?.agentId !== agentId) throw new ServiceError("plan_expired");
      const pin = fromRegistry(agentId, plans.get(planId)?.version);
      plans.delete(planId);
      const agent = pin
        ? SetupAgent.parse({
            agentId,
            name: pin.name,
            source: "custom",
            loginScope: "unknown",
            registryVersions: pin.registryVersions,
            version: pin.version,
            args: pin.command?.split(" ").slice(1),
            state: "missing",
            pathChosen: true,
            enabled: true,
          })
        : get(agentId);
      if ([...runs.values()].some((r) => r.agentId === agentId))
        throw new ServiceError("install_busy");
      const progress = (phase: InstallProgress["phase"], percent?: number) => {
        const event: InstallProgress = { type: "install", agentId, runId, phase, percent };
        if (phase === "done") runs.delete(runId);
        else runs.set(runId, event);
        emit(event);
      };
      progress("starting");
      for (const n of [10, 34, 62, 86, 100]) {
        await wait(320);
        if (!runs.has(runId)) throw new ServiceError("cancelled");
        progress(n === 100 ? "installing" : "downloading", n);
      }
      await wait(360);
      if (!runs.has(runId)) throw new ServiceError("cancelled");
      save({
        ...agent,
        state: "ready",
        path: file(agentId),
        version:
          pin?.version ?? agent.latestVersion ?? presets.find((p) => p[0] === agent.driverId)?.[2],
        update: undefined,
        latestVersion: undefined,
      });
      progress("done", 100);
      return ok;
    },
    async cancelInstall({ runId }) {
      const event = runs.get(runId);
      if (event) {
        runs.delete(runId);
        emit({ ...event, phase: "cancelled" });
      }
      return ok;
    },
    async configure({
      agentId,
      enabled,
      path,
      args,
      env,
      name,
      models,
      defaultModelId,
      fallbackModelId,
      color,
      loginMethod,
      timeoutSeconds,
      vendor,
      reset,
    }) {
      const agent = get(agentId);
      if (reset) {
        if (agent.source !== "builtin") throw new ServiceError("unknown_agent");
        const vendor = directory(platform, "vendors").items.find(
          (i) => i.sourceId === agent.driverId,
        );
        return save({
          ...agent,
          path: file(agent.driverId ?? agentId),
          pathChosen: false,
          enabled: true,
          args:
            agent.driverId === "anti"
              ? ["acp"]
              : agent.driverId === "pi"
                ? []
                : (vendor?.command?.split(" ").slice(1) ?? []),
          models: agent.models
            ?.filter((m) => m.source === "local")
            .map((m) => ({ ...m, label: undefined, hidden: false, favorite: false })),
          defaultModelId: undefined,
          fallbackModelId: undefined,
          color: undefined,
          loginMethod: undefined,
          vendor: undefined,
          timeoutSeconds: undefined,
          storage: undefined,
          envNames: [],
        });
      }
      if (args) validateArgs(args);
      const names = new Set(agent.envNames);
      const order =
        models?.map((choice): SetupModel => {
          const old = agent.models?.find((m) => m.id === choice.id);
          return {
            ...old,
            ...choice,
            name: choice.label ?? (old?.label ? choice.id : old?.name) ?? choice.id,
            source: old?.source ?? "manual",
            verification: old?.verification ?? "pending",
          };
        }) ?? agent.models;
      if (order && new Set(order.map((m) => m.id)).size !== order.length)
        throw new ServiceError("invalid_model");
      if (
        defaultModelId &&
        !order?.some(
          (m) =>
            m.id === defaultModelId &&
            !m.hidden &&
            ["selected", "reported"].includes(m.verification),
        )
      )
        throw new ServiceError("unverified_model");

      if (
        fallbackModelId &&
        !order?.some(
          (m) =>
            m.id === fallbackModelId &&
            !m.hidden &&
            ["selected", "reported"].includes(m.verification),
        )
      )
        throw new ServiceError("unverified_model");
      for (const [key, val] of Object.entries(env ?? {})) {
        if (val === null) names.delete(key);
        else names.add(key);
      }
      validateVariables(Object.fromEntries([...names].map((k) => [k, ""])));
      return save({
        ...agent,
        name: name ?? agent.name,
        fallbackModelId:
          fallbackModelId === null ? undefined : (fallbackModelId ?? agent.fallbackModelId),
        color: color ?? agent.color,
        vendor: vendor ?? agent.vendor,
        loginMethod: loginMethod ?? agent.loginMethod,
        timeoutSeconds: timeoutSeconds ?? agent.timeoutSeconds,
        storage: names.size ? "memory" : undefined,
        models: order,
        defaultModelId:
          defaultModelId === null ? undefined : (defaultModelId ?? agent.defaultModelId),
        enabled: enabled ?? agent.enabled,
        args: args ?? agent.args,
        envNames: [...names],
        ...(path !== undefined && {
          path: path ?? file(agentId),
          pathChosen: !!path,
          state: "ready",
        }),
      });
    },
    async addCustom({ name, command, args, env }) {
      validateArgs(args ?? []);
      validateVariables(env ?? {});
      return save(
        SetupAgent.parse({
          agentId: `custom-${crypto.randomUUID()}`,
          name,
          source: "custom",
          loginScope: "unknown",
          storage: Object.keys(env ?? {}).length ? "memory" : undefined,
          state: "ready",
          enabled: true,
          path: command,
          pathChosen: true,
          args,
          envNames: Object.keys(env ?? {}),
        }),
      );
    },
    async removeCustom({ agentId }) {
      if (!get(agentId).removable && get(agentId).source !== "custom")
        throw new ServiceError("builtin");
      engine?.setupAgent({ ...get(agentId), enabled: false });
      agents.delete(agentId);
      return ok;
    },
    async test({ agentId, command, args }) {
      validateArgs(args ?? [], true);
      await wait(200);
      return { ok: command ? true : get(agentId).state === "ready" };
    },
    async importScan() {
      return { items: structuredClone(items) };
    },
    async importRun({ importIds }) {
      let added = 0,
        skipped = 0;
      for (const id of new Set(importIds)) {
        const item = items.find((i) => i.importId === id);
        if (!item) throw new ServiceError("scan_expired");
        if (imported.has(id)) skipped += item.conversations;
        else {
          imported.add(id);
          added += item.conversations;
        }
      }
      return { imported: added, skipped };
    },
  };
}
