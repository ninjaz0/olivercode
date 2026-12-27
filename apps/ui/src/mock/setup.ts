import {
  type Client,
  type InstallProgress,
  ServiceError,
  SetupAgent,
  type SetupApi,
} from "@olivercode/contracts";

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
export function setupMock(): SetupClient {
  const query = new URLSearchParams(globalThis.location?.search);
  const mac = query.get("os") === "mac";
  const welcome = query.get("scene") === "welcome";
  const file = (id: string) =>
    mac ? `/usr/local/bin/${id}` : `C:\\Users\\你\\AppData\\Local\\OliverCode\\ai\\${id}.exe`;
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
    emit({ type: "agent", agent });
    return structuredClone(agent);
  };
  const status = async () =>
    structuredClone({ agents: [...agents.values()], installs: [...runs.values()] });
  return {
    status,
    refresh: status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async installPlan({ agentId }) {
      const item = presets.find((p) => p[0] === agentId);
      if (!item) throw new ServiceError("no_installer");
      const shell = agentId === "codex" || agentId === "trae" ? "sh" : "bash";
      return {
        source: item[3] + (mac ? ".sh" : ".ps1"),
        command: mac
          ? `/bin/${shell} ./install.sh`
          : 'powershell.exe -NoProfile -NonInteractive -Command "Get-Content -LiteralPath .\\install.ps1 -Encoding UTF8 -Raw | Invoke-Expression"',
      };
    },
    async install({ agentId, runId }) {
      const agent = get(agentId);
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
        version: presets.find((p) => p[0] === agentId)?.[2],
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
    async configure({ agentId, enabled, path, args, env }) {
      const agent = get(agentId);
      const names = new Set(agent.envNames);
      for (const [key, val] of Object.entries(env ?? {})) {
        if (val === null) names.delete(key);
        else names.add(key);
      }
      return save({
        ...agent,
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
      return save(
        SetupAgent.parse({
          agentId: `custom-${crypto.randomUUID()}`,
          name,
          source: "custom",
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
      if (get(agentId).source !== "custom") throw new ServiceError("builtin");
      agents.delete(agentId);
      return ok;
    },
    async test({ agentId, command }) {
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
