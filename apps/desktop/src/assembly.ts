import { mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { type AgentFactory, acpFactory } from "@olivercode/agents";
import {
  type AgentStatus,
  AppSettings,
  type Project,
  type Request,
  type Response,
  ServiceError,
  type Task,
} from "@olivercode/contracts";
import { type Engine, openEngine } from "@olivercode/engine";
import { createFiles } from "@olivercode/files";
import { createGit } from "@olivercode/git";
import { createSchedules, pendingSeeds, systemClock } from "@olivercode/schedules";
import { createSetup, getLogin } from "@olivercode/setup";
import { createSpeech } from "@olivercode/speech";
import { createTerminals, loginShell } from "@olivercode/terminal";
import { type Script, type Step, testingModes } from "@olivercode/testing-agent";
import { createTools } from "@olivercode/tools";
import { z } from "zod";
import { adapterEnvironment, modePaths, type Runtime } from "./config.ts";
import { fileTarget, inside, localPath, safePart, selectedFolder } from "./policy.ts";
import { agentProvider, setupOptions } from "./programs.ts";
import { modeSeeds } from "./seeds.ts";
import { atomic, createSettings, readJson } from "./storage.ts";
import type { Grants } from "./transport.ts";
import { type Call, invoke, type Push } from "./wire.ts";

async function simulation({ adapter, dataDir }: Runtime): Promise<AgentFactory> {
  const dir = join(dataDir, "simulation");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const steps: Step[] = [
    { op: "tool" },
    {
      op: "permission",
      kind: "edit",
      title: "写入「模拟结果.txt」？",
      paths: ["模拟结果.txt"],
      input: { path: "模拟结果.txt" },
    },
    { op: "wait", ms: 600 },
    { op: "write", name: "模拟结果.txt", text: "模拟任务已完成。\r\n" },
    { op: "text", text: "写好了。" },
  ];
  const script: Script = {
    turns: Array.from({ length: 100 }, () => steps),
    planTurn: [
      { op: "tool" },
      { op: "wait", ms: 600 },
      { op: "exitPlan", text: "1. 新建「模拟结果.txt」\n2. 写一句话进去\n3. 打开看一遍" },
    ],
    readTurn: [
      { op: "wait", ms: 400 },
      { op: "text", text: "这是模拟的回答。旁边问只会看，不会改文件。" },
    ],
  };
  await atomic(join(dir, "script.json"), JSON.stringify(script));
  return acpFactory({
    id: adapter.id,
    command: adapter.executable,
    args: [adapter.script, dir],
    env: adapterEnvironment(dir),
    modes: testingModes,
    stopMs: 350,
  });
}

export async function assemble(config: Runtime, emit: (push: Push) => void, signal: AbortSignal) {
  const root = config.dataDir;
  const scratchDir = join(root, "scratch");
  let engine: Engine;
  let git: Awaited<ReturnType<typeof createGit>>;
  let current: AppSettings;
  async function applySettings(next: AppSettings) {
    if (
      next.maxFileMegabytes !== current.maxFileMegabytes ||
      next.keepBackupsDays !== current.keepBackupsDays ||
      next.keepStepsDays !== current.keepStepsDays ||
      JSON.stringify(next.copies) !== JSON.stringify(current.copies)
    ) {
      await engine.updateSettings({
        maxFileMegabytes: next.maxFileMegabytes,
        keepBackupsDays: next.keepBackupsDays,
        keepStepsDays: next.keepStepsDays,
        copies: next.copies,
      });
    }
    current = next;
  }
  function cancelledRead(error: unknown) {
    if (signal.aborted && error instanceof Error && error.name === "AbortError") return;
    throw error;
  }
  const settings = await createSettings(root, applySettings, signal).catch(cancelledRead);
  if (!settings) return;
  current = AppSettings.parse(await settings.handlers.get({}));
  const tools = createTools({ dataDir: join(root, "tools"), builtinDir: config.builtinDir });
  const demo = config.ai.mode === "simulation";
  const paths = modePaths(root, config.ai.mode);
  const scheduleDir = join(root, demo ? "schedules" : "schedules-real");
  const seeds = await modeSeeds(root, !demo, tools);
  if (signal.aborted) {
    await Promise.all([settings.close(), tools.close()]);
    return;
  }
  // Startup recovery owns the toolbox until openEngine resolves. No page can
  // enqueue a new prepare operation during the orphan scan.
  engine = await openEngine({
    dataDir: paths.engine,
    gitPath: config.gitPath,
    setupCopy: (task, id, signal) => git.setupCopy(task, id, signal),
    agents: demo ? new Map([["test", await simulation(config)]]) : new Map(),
    maxFileMegabytes: current.maxFileMegabytes,
    keepBackupsDays: current.keepBackupsDays,
    keepStepsDays: current.keepStepsDays,
    copies: current.copies,
    autoResumeQuota: () => current.autoResumeQuota,
    resumeAfterRestart: () => current.resumeAfterRestart,
    resolveSeed: seeds.resolveSeed,
    releaseSeed: seeds.releaseSeed,
    async listSeeds() {
      const inventory = await seeds.listSeeds();
      if (!inventory.length) return inventory;
      const pending = await pendingSeeds(scheduleDir);
      return inventory.filter((id) => !pending.has(id));
    },
  });

  const index = paths.selected;
  const selected = await readJson(index, z.array(z.string()), [], signal).catch(cancelledRead);
  if (!selected || signal.aborted) {
    // Recovery may have committed changes. Always flush the database before
    // closing the toolbox it uses, even if we never sent a ready snapshot.
    try {
      await engine.close();
    } finally {
      await Promise.all([settings.close(), tools.close()]);
    }
    return;
  }
  const known = new Set(selected);
  const cursor = await engine.request({ type: "events", after: 0, limit: 1 });
  if (cursor.type !== "events") throw new ServiceError("invalid_response");
  const initial = await engine.request({ type: "tasks" });
  const tasks: Task[] = initial.type === "tasks" ? initial.tasks : [];
  for (const task of tasks) {
    // Historic tasks may be imported. Only the picker-backed index can
    // establish an existing network grant, never an imported path alone.
    try {
      known.add(localPath(task.projectDir));
    } catch {
      // The folder may still be selected explicitly later.
    }
  }
  let saveIndex = Promise.resolve();
  async function project(dir: string): Promise<Project> {
    const result = await engine.request({ type: "project", projectDir: dir });
    if (result.type !== "project" || result.projectDir !== dir)
      throw new ServiceError("invalid_project");
    return result;
  }
  async function isTrusted(dir: string) {
    const owner = known.has(dir) ? dir : await engine.copyOwner(dir);
    return (
      !!owner && known.has(owner) && (await realpath(dir)) === dir && (await project(owner)).trusted
    );
  }

  const projects = new Set([...known, ...tasks.flatMap((task) => [task.projectDir, task.workDir])]);
  const stored = await engine.request({ type: "projects" });
  if (stored.type === "projects") for (const item of stored.projects) projects.add(item.projectDir);
  const workers = new Set<Promise<void>>();
  const setup = createSetup(setupOptions(config, projects, engine.importConversation, workers));
  const provider =
    config.ai.mode === "external"
      ? agentProvider(config.ai, config.adapter.executable, setup)
      : undefined;
  const available = new Map<string, boolean | "login_required">();
  if (demo) available.set("test", true);
  function rememberAgent(status: AgentStatus) {
    available.set(
      status.agentId,
      status.installed === false
        ? false
        : status.login === "unauthenticated"
          ? "login_required"
          : true,
    );
  }
  let updating = Promise.resolve();
  function refreshAgents() {
    if (!provider) return Promise.resolve();
    const sync = provider;
    updating = updating
      .catch(() => {})
      .then(async () => {
        await engine.updateSettings({ agents: await sync() });
        const result = await engine.request({ type: "agents" });
        if (result.type !== "agents") throw new ServiceError("invalid_response");
        available.clear();
        for (const { status } of result.agents) rememberAgent(status);
      });
    return updating;
  }
  const shell = loginShell();
  if (config.ai.mode === "external") {
    shell.env = config.ai.terminalEnv;
  } else {
    if (process.platform === "win32") shell.args.push("-NoProfile");
    else shell.args = [];
  }
  const schedules = createSchedules({
    dir: scheduleDir,
    deferStart: true,
    clock: systemClock,
    agentAvailable: (id) => available.get(id) ?? false,
    engine: {
      subscribe: (listener) => engine.subscribe(listener),
      async request(input) {
        const result = await request(input, {});
        // request has just rechecked the picked path and its real location.
        // The engine clears a cached "missing" flag only when work begins.
        if (input.type === "project" && result.type === "project" && result.missing)
          return { ...result, missing: false };
        return result;
      },
    },
    tools: {
      list: tools.handlers.list,
      async prepare(input) {
        const result = await tools.handlers.prepare(input);
        await seeds.prepared(result.seedId);
        return result;
      },
      releaseSeed: seeds.releaseSeed,
    },
  });
  git = await createGit({
    gitPath: config.gitPath,
    isTrusted,
    copyOwner: engine.copyOwner,
    ...engine.git,
    async tasks() {
      const result = await engine.request({ type: "tasks" });
      if (result.type !== "tasks") throw new ServiceError("project_busy");
      return result.tasks;
    },
  });
  const services = {
    git,
    schedules,
    settings,
    tools,
    setup,
    speech: createSpeech({
      dataDir: join(root, "speech"),
      executable: config.adapter.executable,
      worker: join(dirname(config.adapter.script), "speech.mjs"),
      dropFillers: () => current.voice.dropFillers,
    }),
    files: createFiles({ scratchDir, isTrusted }),
    terminal: createTerminals({
      isTrusted,
      shell,
      // Only real AIs have an account. The page names the AI, never the program.
      ...(!demo && { loginCommand: (agentId) => getLogin(setup, agentId) }),
    }),
  };
  const unsubscribe = [
    engine.subscribe((event) => {
      if (event.type === "agent") rememberAgent(event.status);
      if (event.type === "agent_removed") available.delete(event.agentId);
      if (event.type === "project") projects.add(event.projectDir);
      if (event.type === "task") {
        projects.add(event.task.projectDir);
        projects.add(event.task.workDir);
      }
      emit({ service: "engine", event });
    }),
    ...Object.entries(services).map(([service, instance]) =>
      instance.subscribe((event) => {
        // The UI inspects a newly installed agent immediately on "done".
        if (event.type === "install" && event.phase === "done")
          void refreshAgents().catch(() => {});
        emit({ service: service as keyof typeof services, event });
      }),
    ),
  ];

  async function request(input: Request, grants: Grants): Promise<Response> {
    if (input.type === "create" && input.seedId) seeds.check(input.seedId);
    if (input.type === "inspect") await updating;
    if ("projectDir" in input && input.projectDir) {
      const dir = input.projectDir;
      const chosen = grants.folder === dir && (input.type === "project" || input.type === "trust");
      if (
        !chosen &&
        !known.has(dir) &&
        !((input.type === "project" || input.type === "recover") && (await isTrusted(dir)))
      )
        throw new ServiceError("folder_not_selected");
      if ((await realpath(dir)) !== dir) throw new ServiceError("folder_changed");
      if (input.type === "trust" && !chosen && !(await isTrusted(dir)))
        throw new ServiceError("folder_not_selected");
      if (input.type !== "trust" && input.type !== "project" && !(await isTrusted(dir)))
        throw new ServiceError("untrusted_project");
    }
    if ("attachments" in input) {
      let workDir = input.type === "create" ? input.projectDir : undefined;
      for (const file of input.attachments ?? []) {
        if (file.type !== "file") continue;
        if (isAbsolute(file.path)) {
          if (!grants.files?.includes(file.path) || (await realpath(file.path)) !== file.path)
            throw new ServiceError("file_not_selected");
          continue;
        }
        if (!workDir) {
          const result = await engine.request({ type: "tasks" });
          if (result.type === "tasks")
            workDir = result.tasks.find((task) => task.taskId === input.taskId)?.workDir;
        }
        if (!workDir || !(await isTrusted(workDir))) throw new ServiceError("untrusted_project");
        await fileTarget(workDir, file.path, "folder");
      }
    }
    const response = await engine.request(input).catch((error: unknown) => {
      // The engine reports refusals as Error("task_busy"). Keep that reason for the
      // interface, and nothing else: other messages may contain paths or user text.
      const code = error instanceof Error ? error.message : "";
      throw /^[a-z][a-z_]{1,39}$/.test(code) ? new ServiceError(code) : error;
    });
    if (input.type === "login" || input.type === "logout" || input.type === "inspect")
      await refreshAgents();
    if (
      response.type === "receipt" &&
      response.status === "done" &&
      (input.type === "trust" || input.type === "untrust")
    ) {
      if (input.type === "trust") known.add(input.projectDir);
      else known.delete(input.projectDir);
      saveIndex = saveIndex.catch(() => {}).then(() => atomic(index, JSON.stringify([...known])));
      await saveIndex;
    }
    return response;
  }

  return {
    // Hand the worker close() before any version probes run. setup.close()
    // can then interrupt a pending probe and join its child at shutdown.
    async start() {
      await refreshAgents();
      // A storage failure is surfaced on the page. Keep the engine usable.
      if (!signal.aborted) await schedules.start().catch(() => {});
    },
    current,
    tasks,
    seq: cursor.latestSeq,
    async dispatch(call: Call, grants: Grants = {}) {
      if (call.service === "shell") throw new ServiceError("invalid_service");
      if (call.service === "engine") return request(call.input as Request, grants);
      if (call.service === "git" && (call.method === "clone" || call.method === "create")) {
        const { parent, name } = call.input as { parent: string; name: string };
        if (!parent || grants.folder !== parent || (await selectedFolder(parent, root)) !== parent)
          throw new ServiceError("folder_not_selected");
        if (!safePart(name)) throw new ServiceError("invalid_name");
        // A previously trusted but missing folder must never confer trust on a new download.
        const dest = join(parent, name).normalize("NFC").toLowerCase();
        if ([...projects, ...known].some((dir) => inside(dest, dir.normalize("NFC").toLowerCase())))
          throw new ServiceError("folder_exists");
        return invoke(git.handlers, call);
      }
      if (call.service === "terminal" && call.method === "login" && demo)
        throw new ServiceError("simulation_only");
      if (call.service === "tools" && call.method === "prepare") {
        const result = (await invoke(tools.handlers, call)) as Awaited<
          ReturnType<typeof tools.handlers.prepare>
        >;
        await seeds.prepared(result.seedId);
        return result;
      }
      if (call.service === "files" || call.service === "terminal") {
        const { projectDir } = call.input as { projectDir?: string };
        if (projectDir && !(await isTrusted(projectDir)))
          throw new ServiceError("untrusted_project");
      }
      if (call.service === "setup") {
        if (demo && call.method === "install") throw new ServiceError("simulation_only");
        const result = await invoke(setup.handlers, call);
        if (demo && (call.method === "status" || call.method === "refresh")) {
          const info = result as Awaited<ReturnType<typeof setup.handlers.status>>;
          return {
            ...info,
            agents: [
              {
                agentId: "test",
                name: "模拟 AI",
                version: "1.0.0",
                source: "builtin",
                enabled: true,
                state: "ready",
              },
              ...info.agents,
            ],
          };
        }
        if (call.method === "install") await updating;
        if (["refresh", "configure", "addCustom", "removeCustom", "test"].includes(call.method))
          await refreshAgents();
        return result;
      }
      return invoke(services[call.service].handlers, call);
    },
    async close() {
      const results = await Promise.allSettled([
        saveIndex,
        schedules.close(),
        settings.close(),
        git.close(),
        services.files.close(),
        services.speech.close(),
        services.terminal.close(),
        setup.close(),
      ]);
      await Promise.all(workers);
      await updating.catch(() => {});
      results.push(...(await Promise.allSettled([engine.close()])));
      results.push(...(await Promise.allSettled([tools.close()])));
      for (const off of unsubscribe) off();
      if (results.some((r) => r.status === "rejected")) throw new ServiceError("close_failed");
    },
  };
}
