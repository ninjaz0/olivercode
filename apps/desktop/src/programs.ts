import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import { type AgentFactory, acpFactory, type Launch } from "@olivercode/agents";
import { ServiceError } from "@olivercode/contracts";
import {
  type createSetup,
  displayOptions,
  getLaunches,
  type ImportConversation,
  type InstanceLaunch,
  mergeEnvironment,
  type SetupOptions,
  type SystemInfo,
  verifyFile,
} from "@olivercode/setup";
import { instanceFactory } from "../../../packages/agents/src/vendors/instance.ts";
import { piFactory } from "../../../packages/agents/src/vendors/pi-rpc.ts";
import {
  networkEnvironment,
  networkRelay,
  relayEnvironment,
} from "../../../packages/launcher/proxy.ts";
import { childEnvironment, type Runtime } from "./config.ts";

type External = Extract<Runtime["ai"], { mode: "external" }>;

export function setupIO(
  env: Record<string, string>,
  workers = new Set<Promise<void>>(),
): Pick<SetupOptions, "run" | "download" | "binary" | "latest"> {
  function run<T>(
    workerData: object,
    signal: AbortSignal,
    progress?: (value: number) => void,
  ): Promise<T> {
    signal.throwIfAborted();
    const relay = networkRelay();
    const vars =
      relay && "type" in workerData && workerData.type !== "run"
        ? { ...env, ...relayEnvironment(relay), http_proxy: relay, https_proxy: relay }
        : networkEnvironment(env);
    const worker = new Worker(
      new URL(import.meta.url.endsWith(".ts") ? "./probe.ts" : "./probe.mjs", import.meta.url),
      { workerData, env: vars, execArgv: [] },
    );
    // setup can stop awaiting a cancelled operation before the native child
    // has exited. Keep shutdown pending until its runner has actually exited.
    const exit = Promise.withResolvers<void>();
    workers.add(exit.promise);
    const cancel = () => worker.postMessage("cancel");
    signal.addEventListener("abort", cancel, { once: true });
    return new Promise<T>((resolve, reject) => {
      const fail = () => reject(new ServiceError(signal.aborted ? "cancelled" : "run_failed"));
      worker.on("message", (message) => {
        if (message.type === "progress") progress?.(message.percent);
        else if (message.type === "result") resolve(message.result);
        else fail();
      });
      worker.once("error", fail);
      worker.once("exit", () => {
        signal.removeEventListener("abort", cancel);
        workers.delete(exit.promise);
        exit.resolve();
        fail();
      });
    });
  }
  return {
    run: ({ signal, ...request }) => run({ type: "run", request }, signal),
    download: ({ url, signal, progress }) => run({ type: "download", url }, signal, progress),
    binary: ({ url, signal, progress }) => run({ type: "binary", url }, signal, progress),
    latest: (url, signal) => run({ type: "latest", url }, signal),
  };
}

export function setupOptions(
  config: Runtime,
  projects: Set<string>,
  importConversation: ImportConversation,
  workers: Set<Promise<void>>,
): SetupOptions {
  const { ai, dataDir } = config;
  const platform =
    process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";
  const system: SystemInfo = {
    platform,
    projectDirs: () => [...projects],
    homeDir: dataDir,
    path: "",
    systemBins: [],
    systemRoot: process.env.SystemRoot,
  };
  const base = {
    system,
    importConversation,
    dataDir: join(dataDir, ai.mode === "simulation" ? "setup-demo" : "setup"),
  };
  if (ai.mode === "simulation")
    return {
      ...base,
      // No inherited search directories, execution, downloads or installer scripts.
      run: async () => ({ exitCode: 1, stdout: "" }),
      download: async () => {
        throw new ServiceError("simulation_only");
      },
    };
  const { env, homeDir } = ai;
  return {
    ...base,
    loginEnv: env,
    managed: true,
    system: {
      ...system,
      homeDir,
      path: env.PATH ?? "",
      systemBins: undefined,
      localAppData: env.LOCALAPPDATA,
      appData: env.APPDATA,
      npmPrefix: env.NPM_CONFIG_PREFIX,
    },
    ...setupIO({ ...childEnvironment(dataDir), ...env }, workers),
  };
}

export function launchConfig(ai: External, executable: string, launch: Launch): Launch {
  const driver = "driverId" in launch ? launch.driverId : launch.id;
  const bundled = driver === "codex" || driver === "claude";
  const env = mergeEnvironment(
    childEnvironment(ai.homeDir),
    ai.env,
    launch.env ?? {},
    "searchPath" in launch && typeof launch.searchPath === "string"
      ? { PATH: launch.searchPath }
      : {},
  );
  launch = { ...launch, isolatedEnv: true };
  if (!bundled) return { ...launch, env };
  return {
    ...launch,
    command: executable,
    args: [launch.command, ...(launch.args ?? [])],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
  };
}

// Reusing unchanged factory identities preserves agent status and live sessions.
export function agentProvider(
  ai: External,
  executable: string,
  setup: ReturnType<typeof createSetup>,
  projects = new Set<string>(),
) {
  const previous = new Map<string, { launch: Launch; version?: string; factory: AgentFactory }>();
  const sync = async () => {
    const list = await getLaunches(setup, ai.adapters);
    const { agents } = await setup.handlers.status({});
    const result = new Map<string, AgentFactory>();
    for (const item of list) {
      const version = agents.find((x) => x.agentId === item.id)?.version;
      const launch = launchConfig(ai, executable, item);
      const old = previous.get(item.id);
      const factory: AgentFactory =
        old && old.version === version && isDeepStrictEqual(old.launch, launch)
          ? old.factory
          : instanceFactory(launch, {
              revision: item.revision,
              boundary: item.boundary,
              defaultModelId: item.defaultModelId,
              fallbackModelId: item.fallbackModelId,
              custom: item.custom,
              secrets: item.envNames.map((name) => item.env?.[name] ?? "").filter(Boolean),
              async beforeStart() {
                if (item.integrity) await verifyFile(item.command, { integrity: item.integrity });
                if (previous.get(item.id)?.factory !== factory)
                  throw new ServiceError("plan_expired");
                if (setup.installing()) throw new ServiceError("install_busy");
              },
              display: (options, initial) =>
                displayOptions(
                  options,
                  item.preferences,
                  initial ? item.defaultModelId : undefined,
                  item.fallbackModelId,
                ),
              report: (models, cwd, checkedAt) => {
                if (previous.get(item.id)?.factory !== factory) return;
                void setup
                  .observe(item.id, item.revision, {
                    models,
                    checkedAt,
                    projectDir: projects.has(cwd) ? cwd : undefined,
                  })
                  .catch(() => {});
              },
            });
      previous.set(item.id, { launch, version, factory });
      result.set(item.id, factory);
    }
    for (const id of previous.keys()) if (!result.has(id)) previous.delete(id);
    return result;
  };

  return Object.assign(sync, {
    async tryModel(agentId: string, modelId: string, signal: AbortSignal, root: string) {
      const saved = previous.get(agentId);
      if (!saved) return false;
      const dir = await mkdtemp(join(root, "model-"));
      let agent: ReturnType<AgentFactory> | undefined;
      const close = () => {
        void agent?.close().catch(() => {});
      };
      try {
        signal.throwIfAborted();
        const launch = saved.launch as InstanceLaunch;
        if (launch.integrity) await verifyFile(launch.command, { integrity: launch.integrity });
        signal.throwIfAborted();
        if (previous.get(agentId) !== saved || setup.installing()) return false;
        agent = (
          launch.driverId === "pi"
            ? piFactory({ ...launch, piRoot: dir })
            : acpFactory({ ...launch, extraModels: [modelId] })
        )(dir, () => {});
        signal.addEventListener("abort", close, { once: true });
        await agent.status();
        await agent.newSession();
        await agent.setModel(modelId);
        const options = (await agent.status()).configOptions;
        return (
          previous.get(agentId) === saved &&
          options.filter((o) => o.category === "model").length === 1 &&
          options.some((o) => o.category === "model" && o.currentValue === modelId)
        );
      } finally {
        signal.removeEventListener("abort", close);
        await agent?.close();
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  });
}
