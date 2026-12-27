import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import { type AgentFactory, acpFactory, type Launch } from "@olivercode/agents";
import { ServiceError } from "@olivercode/contracts";
import {
  type createSetup,
  getLaunches,
  type ImportConversation,
  type SetupOptions,
  type SystemInfo,
} from "@olivercode/setup";
import { childEnvironment, type Runtime } from "./config.ts";

type External = Extract<Runtime["ai"], { mode: "external" }>;

export function setupIO(
  env: Record<string, string>,
  workers = new Set<Promise<void>>(),
): Pick<SetupOptions, "run" | "download"> {
  function run<T>(
    workerData: object,
    signal: AbortSignal,
    progress?: (value: number) => void,
  ): Promise<T> {
    signal.throwIfAborted();
    const worker = new Worker(
      new URL(import.meta.url.endsWith(".ts") ? "./probe.ts" : "./probe.mjs", import.meta.url),
      { workerData, env, execArgv: [] },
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
  const bundled = launch.id === "codex" || launch.id === "claude";
  const env = { ...ai.env, ...launch.env };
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
) {
  const previous = new Map<string, { launch: Launch; version?: string; factory: AgentFactory }>();
  return async () => {
    const list = await getLaunches(setup, ai.adapters);
    const { agents } = await setup.handlers.status({});
    const result = new Map<string, AgentFactory>();
    for (const item of list) {
      const version = agents.find((x) => x.agentId === item.id)?.version;
      const launch = launchConfig(ai, executable, item);
      const old = previous.get(item.id);
      const factory =
        old && old.version === version && isDeepStrictEqual(old.launch, launch)
          ? old.factory
          : acpFactory(launch);
      previous.set(item.id, { launch, version, factory });
      result.set(item.id, factory);
    }
    for (const id of previous.keys()) if (!result.has(id)) previous.delete(id);
    return result;
  };
}
