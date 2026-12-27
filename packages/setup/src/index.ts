import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  type InstallProgress,
  type Service,
  ServiceError,
  type SetupAgent,
  type SetupApi,
} from "@olivercode/contracts";
import type { Launch } from "../../agents/src/config.ts";
import { createHistory, type ImportConversation } from "./history.ts";
import { installPlan, installProgram } from "./install.ts";
import { loadPrograms, savePrograms } from "./preferences.ts";
import {
  type Adapters,
  builtin,
  findProgram,
  inspectProgram,
  type LoginCommand,
  launchOf,
  loginOf,
  type Probe,
  type Program,
  searchPath,
  validateProgram,
} from "./programs.ts";
import { type Downloader, interrupted } from "./runtime.ts";

export type { ImportConversation, ImportedConversation } from "./history.ts";
export { downloadScript } from "./install.ts";
export type { Adapters, LoginCommand, SystemInfo } from "./programs.ts";
export {
  type Downloader,
  type Runner,
  type RunRequest,
  runProgram,
} from "./runtime.ts";

export interface SetupOptions extends Probe {
  download: Downloader;
  importConversation?: ImportConversation;
  installTimeoutMs?: number;
  // Same selected proxy and config paths as the external adapter process.
  loginEnv?: Record<string, string>;
}
type Setup = Service<typeof SetupApi>;
type Listener = Parameters<Setup["subscribe"]>[0];
const providers = new WeakMap<Setup, (adapters: Adapters) => Promise<Launch[]>>();
const logins = new WeakMap<Setup, (agentId: string) => Promise<LoginCommand | undefined>>();

// This is a local service hook, deliberately absent from SetupApi.
export function getLogin(setup: Setup, agentId: string) {
  const provide = logins.get(setup);
  if (!provide) throw new ServiceError("invalid_setup");
  return provide(agentId);
}

// Utility process only. Never pass the returned Launch objects to the renderer.
export function getLaunches(setup: Setup, adapters: Adapters): Promise<Launch[]> {
  const provide = providers.get(setup);
  if (!provide) throw new ServiceError("invalid_setup");
  return provide(adapters);
}

const ok = { ok: true } as const;

export function createSetup(options: SetupOptions): Setup {
  const { dataDir, system } = options;
  if (!isAbsolute(dataDir) || !isAbsolute(system.homeDir)) throw new ServiceError("invalid_path");
  const stop = new AbortController();
  const history = createHistory(system, options.importConversation, stop.signal);
  const listeners = new Set<Listener>();
  const active = new Map<string, { event: InstallProgress; controller: AbortController }>();
  let programs: Program[] | undefined;
  const agents = new Map<string, SetupAgent>();
  let queue = Promise.resolve();
  function serial<T>(work: (list: Program[]) => Promise<T>) {
    const job = queue.then(async () => {
      if (stop.signal.aborted) throw new ServiceError("closed");
      programs ??= await loadPrograms(dataDir, system);
      return work(programs);
    });
    queue = job.then(
      () => {},
      () => {},
    );
    return job;
  }

  function emit(event: Parameters<Listener>[0]) {
    for (const listener of listeners) {
      try {
        listener(structuredClone(event));
      } catch {
        listeners.delete(listener);
      }
    }
  }
  function publish(agent: SetupAgent) {
    agents.set(agent.agentId, agent);
    emit({ type: "agent", agent });
    return structuredClone(agent);
  }
  function find(list: Program[], id: string) {
    const result = list.find((p) => p.agentId === id);
    if (!result) throw new ServiceError("unknown_agent");
    return result;
  }
  function agentOf(program: Program) {
    const agent = agents.get(program.agentId);
    if (!agent) throw new ServiceError("unknown_agent");
    return agent;
  }
  function checkBusy(agentId: string) {
    if ([...active.values()].some((a) => a.event.agentId === agentId))
      throw new ServiceError("install_busy");
  }
  async function check(program: Program, signal = stop.signal) {
    return inspectProgram(program, options, await searchPath(system, dataDir), signal);
  }
  async function change(list: Program[], next: Program) {
    validateProgram(next, system);
    const status = await check(next);
    const index = list.findIndex((p) => p.agentId === next.agentId);
    const updated = index === -1 ? [...list, next] : list.with(index, next);
    await savePrograms(dataDir, updated);
    programs = updated;
    return publish(status);
  }
  function status(refresh: boolean) {
    return serial(async (list) => {
      if (refresh || list.some((p) => !agents.has(p.agentId))) {
        const search = await searchPath(system, dataDir);
        const checked = await Promise.all(
          list.map((p) => inspectProgram(p, options, search, stop.signal)),
        );
        for (const agent of checked) publish(agent);
      }
      return structuredClone({
        agents: list.map(agentOf),
        installs: [...active.values()].map((a) => a.event),
      });
    });
  }

  const pending = new Set<Promise<unknown>>();
  function track<T>(job: Promise<T>) {
    pending.add(job);
    const finish = () => pending.delete(job);
    void job.then(finish, finish);
    return job;
  }

  async function install(agentId: string, runId: string) {
    if (stop.signal.aborted) throw new ServiceError("closed");
    if (active.has(runId)) throw new ServiceError("install_busy");
    checkBusy(agentId);
    installPlan(agentId, system);
    const controller = new AbortController();
    const signal = AbortSignal.any([
      stop.signal,
      controller.signal,
      AbortSignal.timeout(options.installTimeoutMs ?? 600000),
    ]);
    const progress = (phase: InstallProgress["phase"], percent?: number, code?: string) => {
      const event: InstallProgress = { type: "install", runId, agentId, phase, percent, code };
      if (phase === "done" || phase === "cancelled" || phase === "failed") active.delete(runId);
      else active.set(runId, { event, controller });
      emit(event);
    };
    progress("starting");
    try {
      const program = await serial(async (list) => find(list, agentId));
      if (program.path) throw new ServiceError("path_chosen");
      if (!program.enabled) throw new ServiceError("disabled");
      await installProgram(agentId, options, signal, progress);
      const result = await serial(async (list) =>
        publish(await check(find(list, agentId), signal)),
      );
      if (signal.aborted) throw interrupted(signal);
      if (result.state !== "ready") throw new ServiceError("verify_failed");
      progress("done", 100);
      return ok;
    } catch (error) {
      const code = signal.aborted
        ? interrupted(signal).code
        : error instanceof ServiceError &&
            ["path_chosen", "disabled", "download_failed", "verify_failed", "load_failed"].includes(
              error.code,
            )
          ? error.code
          : "install_failed";
      progress(code === "cancelled" ? "cancelled" : "failed", undefined, code);
      throw new ServiceError(code);
    }
  }

  const service: Setup = {
    handlers: {
      status: () => status(false),
      refresh: () => status(true),
      installPlan: async ({ agentId }) => installPlan(agentId, system),
      install: ({ agentId, runId }) => track(install(agentId, runId)),
      cancelInstall: async ({ runId }) => {
        active.get(runId)?.controller.abort();
        return ok;
      },
      configure: (patch) =>
        serial(async (list) => {
          checkBusy(patch.agentId);
          const program = structuredClone(find(list, patch.agentId));
          if (patch.enabled !== undefined) program.enabled = patch.enabled;
          if (patch.path !== undefined) {
            if (!patch.path && !builtin(program.agentId)) throw new ServiceError("invalid_path");
            program.path = patch.path ?? undefined;
          }
          if (patch.args) program.args = [...patch.args];
          const env = new Map(Object.entries(program.env));
          for (const [key, value] of Object.entries(patch.env ?? {})) {
            if (value === null) env.delete(key);
            else env.set(key, value);
          }
          program.env = Object.fromEntries(env);
          return change(list, program);
        }),
      addCustom: (input) =>
        serial((list) =>
          change(list, {
            agentId: `custom-${randomUUID()}`,
            enabled: true,
            name: input.name.trim(),
            path: input.command,
            args: [...input.args],
            env: { ...input.env },
          }),
        ),
      removeCustom: ({ agentId }) =>
        serial(async (list) => {
          if (builtin(agentId)) throw new ServiceError("builtin");
          find(list, agentId);
          const next = list.filter((p) => p.agentId !== agentId);
          await savePrograms(dataDir, next);
          programs = next;
          agents.delete(agentId);
          return ok;
        }),
      test: ({ agentId, command, args }) =>
        serial(async (list) => {
          if (command) {
            const draft = {
              agentId: "draft",
              name: "draft",
              path: command,
              args: args ?? [],
              enabled: true,
              env: {},
            };
            validateProgram(draft, system);
            const status = await check(draft);
            return status.state === "ready" ? ok : { ok: false, code: status.state };
          }
          const info = publish(await check(find(list, agentId)));
          return info.state === "ready"
            ? ok
            : { ok: false, code: info.enabled ? info.state : "disabled" };
        }),
      importScan: () => track(history.scan()),
      importRun: ({ importIds }) => track(history.run(importIds)),
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      stop.abort();
      await Promise.allSettled([queue, ...pending]);
      listeners.clear();
      providers.delete(service);
      logins.delete(service);
    },
  };
  logins.set(service, async (agentId) => {
    if (!builtin(agentId)?.login.terminal) return;
    await status(false);
    return serial(async (list) => {
      checkBusy(agentId);
      const program = find(list, agentId);
      return loginOf(agentOf(program), program, options, options.loginEnv);
    });
  });
  providers.set(service, async (adapters) => {
    await status(false);
    return serial(async (list) => {
      const search = await searchPath(system, dataDir);
      const launches: Launch[] = [];
      for (const program of list) {
        const info = agentOf(program);
        if (!info.path || info.state !== "ready" || !info.enabled) continue;
        // Projects and links can change after the last version check.
        if (!(await findProgram(info.path, system, search))) continue;
        const launch = launchOf(info, program, adapters, system, search);
        if (launch) launches.push(launch);
      }
      return launches;
    });
  });
  return service;
}
