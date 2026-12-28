import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type AgentFactory, acpFactory } from "@olivercode/agents";
import { presets } from "@olivercode/appearance";
import { createAppearance } from "@olivercode/appearance/storage";
import { createConnect } from "@olivercode/connect";
import {
  type AgentStatus,
  AppSettings,
  BalanceFile,
  downloadFolders,
  type EngineRequest,
  effectiveSettings,
  FlowsApi,
  gitPreferences,
  limitPermission,
  type Project,
  type Response,
  SchedulesApi,
  ServiceError,
  SpeechApi,
  type Task,
  VaultSettings,
} from "@olivercode/contracts";
import { type Engine, type EngineOptions, openEngine, rebuildSearch } from "@olivercode/engine";
import { createFiles } from "@olivercode/files";
import { createForge } from "@olivercode/forge";
import { createGit, desktopMachine } from "@olivercode/git";
import { capacity, createBackup, createHealth } from "@olivercode/health";
import { createIssues, emptyData, IssueData, issueTools } from "@olivercode/issues";
import { createComputers, createRemote } from "@olivercode/remote";
import {
  conditions,
  createFlows,
  createSchedules,
  pendingSeeds,
  scratchFolders,
  systemClock,
} from "@olivercode/schedules";
import { createSetup, getLogin, type Vault } from "@olivercode/setup";
import { createSpeech } from "@olivercode/speech";
import { createTerminals, loginShell } from "@olivercode/terminal";
import { type Script, type Step, testingModes } from "@olivercode/testing-agent";
import { createText, TextStore } from "@olivercode/text";
import { createTools } from "@olivercode/tools";
import { createBalances, createUsage } from "@olivercode/usage";
import { connectDriver, createVaults, desktopCLI } from "@olivercode/vaults";
import { z } from "zod";
import { observe } from "../../host/src/diagnostics.ts";
import { allowAgent, allowRemote, checkAccess } from "../../host/src/limits.ts";
import { outsideService } from "../../host/src/outside.ts";
import { allowsNotice } from "./activity.ts";
import type { BrowserBridge } from "./browser/transport.ts";
import { adapterEnvironment, childEnvironment, modePaths, type Runtime } from "./config.ts";
import { authorizeEnginePaths } from "./engine-consent.ts";
import { fileTarget, inside, localPath, relativeFile, safePart, selectedFolder } from "./policy.ts";
import { agentProvider, setupOptions } from "./programs.ts";
import { dispatchedSecret } from "./secret-scope.ts";
import { modeSeeds } from "./seeds.ts";
import { atomic, createSettings, readJson } from "./storage.ts";
import type { Grants } from "./transport.ts";
import { linkPolicy } from "./windows/links.ts";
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

export async function assemble(
  config: Runtime,
  emit: (push: Push) => void,
  signal: AbortSignal,
  vault?: Vault,
  browser?: BrowserBridge,
) {
  const root = config.dataDir;
  const policy = config.organization?.policy;
  const permissionCeiling = limitPermission(
    config.permissionCeiling ?? "all",
    policy?.permissionCeiling,
  );
  const ceiling =
    config.permissionCeiling || policy?.permissionCeiling ? permissionCeiling : undefined;
  const disabledMcp = policy?.disabled?.includes("mcp");
  const allowed = (id: string) => allowAgent(policy, id);
  const scratchDir = join(root, "scratch");
  let engine: Engine;
  const loginLocks = new Map<string, Set<string>>();
  let installing = () => false;
  function beforeTurn(id: string) {
    if (!allowed(id)) throw new ServiceError("managed_policy");
    if (installing()) throw new ServiceError("install_busy");
    if ([...loginLocks.values()].some((group) => group.has(id))) throw new ServiceError("busy");
  }
  const terminals = new Map<string, string>();
  const opening = new Set<{ root: string }>();
  let git: Awaited<ReturnType<typeof createGit>>;
  let current: AppSettings;
  async function applySettings(next: AppSettings) {
    if (
      next.health.parallel !== current.health.parallel ||
      next.health.protectLinux !== current.health.protectLinux ||
      next.maxFileMegabytes !== current.maxFileMegabytes ||
      next.keepBackupsDays !== current.keepBackupsDays ||
      next.keepPreviewDays !== current.keepPreviewDays ||
      next.keepStepsDays !== current.keepStepsDays ||
      next.autoSettleDays !== current.autoSettleDays ||
      !isDeepStrictEqual(next.textLimits, current.textLimits) ||
      JSON.stringify(next.textModels) !== JSON.stringify(current.textModels) ||
      JSON.stringify(next.snoozePresets) !== JSON.stringify(current.snoozePresets) ||
      JSON.stringify(next.copies) !== JSON.stringify(current.copies) ||
      JSON.stringify(next.taskSettings) !== JSON.stringify(current.taskSettings)
    ) {
      await engine.updateSettings({
        taskLimit: next.health.parallel || (await capacity(next.health.protectLinux)).recommended,
        maxFileMegabytes: next.maxFileMegabytes,
        keepBackupsDays: next.keepBackupsDays,
        keepPreviewDays: next.keepPreviewDays,
        keepStepsDays: next.keepStepsDays,
        autoSettleDays: next.autoSettleDays,
        textModels: next.textModels,
        textLimits: next.textLimits,
        snoozePresets: next.snoozePresets,
        copies: next.copies,
        taskSettings: next.taskSettings,
      });
    }
    const change = !isDeepStrictEqual(current.voice, next.voice);
    current = next;
    if (change) services.speech.refresh();
  }
  function cancelledRead(error: unknown) {
    if (signal.aborted && error instanceof Error && error.name === "AbortError") return;
    throw error;
  }
  const settings = await createSettings(root, applySettings, signal, policy).catch(cancelledRead);
  if (!settings) return;
  current = AppSettings.parse(await settings.handlers.get({}));
  const demo = config.ai.mode === "simulation";
  const paths = modePaths(root, config.ai.mode);
  const modeFile = join(root, "controller.json");
  const peerOptions = {
    allowed: () => allowRemote(policy),
    dataDir: paths.engine,
    vault: demo ? undefined : vault,
    setController: (enabled: boolean) => atomic(modeFile, JSON.stringify(enabled)),
  };
  if (
    allowRemote(policy) &&
    (await readJson(modeFile, z.boolean(), false, signal).catch(cancelledRead))
  ) {
    const computers = createComputers({ ...peerOptions, controller: true });
    const appearance = createAppearance(root, () => current, atomic);
    const off = computers.subscribe((event) => emit({ service: "computers", event }));
    return {
      start: async () => {},
      current,
      tasks: [] as Task[],
      seq: 0,
      power: () => {},
      async dispatch(call: Call, _grants: Grants = {}) {
        if (call.service === "computers") return invoke(computers.handlers, call);
        if (call.service === "settings" && call.method === "get") return current;
        if (call.service === "appearance" && call.method === "read")
          return invoke(appearance.handlers, call);
        if (call.service === "engine" && (call.input as EngineRequest).type === "events")
          return { type: "events", events: [], latestSeq: 0, resetRequired: true };
        throw new ServiceError("controller_only");
      },
      async close() {
        off();
        await Promise.all([computers.close(), settings.close(), appearance.close()]);
      },
    };
  }
  if (signal.aborted) {
    await settings.close();
    return;
  }
  const tools = createTools({ dataDir: join(root, "tools"), builtinDir: config.builtinDir });
  const scheduleDir = join(root, demo ? "schedules" : "schedules-real");
  const seeds = await modeSeeds(root, !demo, tools);
  if (signal.aborted) {
    await Promise.all([settings.close(), tools.close()]);
    return;
  }
  const projects = new Set<string>();
  const workers = new Set<Promise<void>>();
  const baseSetup = setupOptions(
    config,
    projects,
    (input) => engine.importConversation(input),
    workers,
  );
  const vaultFile = join(root, demo ? "vaults-demo.json" : "vaults.json");
  const vaults = createVaults(
    {
      load: () =>
        readJson(vaultFile, VaultSettings, { revision: 0, sources: [], saved: [] }, signal),
      save: (next) => atomic(vaultFile, JSON.stringify(next)),
    },
    config.ai.mode === "external"
      ? {
          connect: vault
            ? connectDriver(
                vault,
                () =>
                  !policy?.disabled?.includes("network") &&
                  (!policy?.expiresAt || policy.expiresAt > Date.now()),
              )
            : undefined,
          onepassword: desktopCLI(baseSetup.system, root, {
            ...childEnvironment(root),
            ...config.ai.env,
          }),
        }
      : {},
  );
  const connect = await createConnect({
    archive: (ref) => engine.readApp(ref),
    system: baseSetup.system,
    dir: join(root, demo ? "connect-demo" : "connect"),
    variables: config.ai.mode === "external" ? config.ai.terminalEnv : {},
    vault: demo ? undefined : vault,
    async resolve({ projectDir, taskId }) {
      let task: Task | undefined;
      if (taskId) {
        const list = await engine.request({ type: "tasks" });
        task = list.type === "tasks" ? list.tasks.find((t) => t.taskId === taskId) : undefined;
        if (!task || (projectDir && task.projectDir !== projectDir))
          throw new ServiceError("task_changed");
        projectDir = task.projectDir;
      }
      const workDir = task?.workDir ?? projectDir;
      if (
        (projectDir && (!known.has(projectDir) || !(await isTrusted(projectDir)))) ||
        (workDir && workDir !== projectDir && !(await isTrusted(workDir)))
      )
        throw new ServiceError("untrusted_project");
      const agentId = task?.agentId ?? effectiveSettings(current, projectDir, taskId).agentId;
      return {
        projectDir,
        workDir,
        taskId,
        commands: task?.commands,
        injectable: agentId ? injection.get(agentId) : undefined,
      };
    },
  });
  // Startup recovery owns the toolbox until openEngine resolves. No page can
  // enqueue a new prepare operation during the orphan scan.
  const settlementPolicy = linkPolicy(() => current.organizer);
  let appTools: NonNullable<EngineOptions["appTools"]> = () => ({});
  const textFile = join(root, "text-services.json");
  const text = createText({
    demo,
    vault: demo ? undefined : vault,
    initial: demo ? [] : await readJson(textFile, TextStore, []),
    save: (records) => atomic(textFile, JSON.stringify(records)),
  });
  let outside: ReturnType<typeof outsideService> | undefined;
  engine = await openEngine({
    outsideCommand: (id, dir, task) => outside?.guard(id, dir, task),
    textGenerator: text.generate,
    appTools: () => appTools(),
    resolveSecret: vaults.take,
    secretAutomation: demo
      ? undefined
      : {
          target: (task, command) =>
            dispatchedSecret(task, command, schedules.handlers, flows.handlers),
          automatic: vaults.automatic,
          authorize: vaults.authorize,
          revoke: vaults.revoke,
        },
    gateway: demo || disabledMcp ? undefined : connect.gateway,
    settlementPolicy,
    dataDir: paths.engine,
    taskLimit: current.health.parallel || (await capacity(current.health.protectLinux)).recommended,
    beforeTurn,
    appSettings: () => current,
    handoffChars: () => current.handoffChars,
    permissionCeiling: ceiling,
    mcp: {
      browser,
      command: config.adapter.executable,
      script: join(import.meta.dirname, "bridge.mjs"),
    },
    gitPath: config.gitPath,
    setupCopy: (task, id, signal) => git.setupCopy(task, id, signal),
    agents: demo && allowed("test") ? new Map([["test", await simulation(config)]]) : new Map(),
    maxFileMegabytes: current.maxFileMegabytes,
    keepBackupsDays: current.keepBackupsDays,
    keepPreviewDays: current.keepPreviewDays,
    keepStepsDays: current.keepStepsDays,
    autoSettleDays: current.autoSettleDays,
    textModels: current.textModels,
    textLimits: current.textLimits,
    snoozePresets: current.snoozePresets,
    copies: current.copies,
    taskSettings: current.taskSettings,
    copyInUse: (root) =>
      [...terminals.values()].includes(root) || [...opening].some((p) => p.root === root),
    autoResumeQuota: () => current.autoResumeQuota,
    idleCompaction: () => current.idleCompaction,
    resumeAfterRestart: (task) =>
      effectiveSettings(current, task.projectDir, task.taskId).resumeAfterRestart,
    resumeInterrupted: () => !!config.initialLaunch && current.resumeInterrupted,
    compactQueueOnRestart: () => current.compactQueueOnRestart,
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
      await Promise.all([
        settings.close(),
        tools.close(),
        connect.close(),
        text.close(),
        vaults.close(),
      ]);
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

  for (const dir of [...known, ...tasks.flatMap((task) => [task.projectDir, task.workDir])])
    projects.add(dir);
  const stored = await engine.request({ type: "projects" });
  if (stored.type === "projects") for (const item of stored.projects) projects.add(item.projectDir);
  let provider: ReturnType<typeof agentProvider> | undefined;

  const confirmedArguments = new WeakSet<object>();
  const setup = createSetup({
    loggingIn: () => loginLocks.size > 0,
    confirmedArguments,
    permissionCeiling: ceiling,
    ...baseSetup,
    vault: demo ? undefined : vault,
    async tasks() {
      const result = await engine.request({ type: "tasks" });
      if (result.type !== "tasks") throw new ServiceError("invalid_response");
      return result.tasks;
    },
    tryModel: (id, modelId, signal) =>
      provider?.tryModel(id, modelId, signal, root) ?? Promise.resolve(false),
  });
  installing = setup.installing;
  provider =
    config.ai.mode === "external"
      ? agentProvider(config.ai, config.adapter.executable, setup, projects)
      : undefined;
  const available = new Map<string, boolean | "login_required">();
  const injection = new Map<string, boolean | undefined>();
  if (demo && allowed("test")) available.set("test", true);
  function rememberAgent(status: AgentStatus) {
    injection.set(status.agentId, status.capabilities.mcp);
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
        const agents = await sync();
        for (const id of agents.keys()) if (!allowed(id)) agents.delete(id);
        await engine.updateSettings({ agents });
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
  const scratch = scratchFolders(scratchDir, join(scheduleDir, "scratch"));
  const schedules = createSchedules({
    dir: scheduleDir,
    deferStart: true,
    condition: conditions(),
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
  const file = join(paths.engine, "engine.sqlite");
  const usage = createUsage(file);
  const terminal = createTerminals({
    dataDir: paths.engine,
    defaults: () => current.terminalActions ?? [],
    engine,
    tasks,
    demo,
    isTrusted,
    shell,
    // Only real AIs have an account. The page names the AI, never the program.
    ...(!demo && { loginCommand: (agentId) => getLogin(setup, agentId) }),
  });
  const health = createHealth({
    file,
    tasks,
    settings: () => current,
    pruned: usage.pruned,
    searchSql: rebuildSearch,
    worker: join(dirname(config.adapter.script), "maintenance.mjs"),
    executable: config.adapter.executable,
    owned: engine.activeProcesses,
    checks: () => [...engine.activeChecks(), ...terminal.activeActions()],
    releaseMemory: engine.releaseMemory,
    async stop(taskId) {
      const result = await engine.request({ type: "stop", commandId: randomUUID(), taskId });
      if (result.type !== "receipt" || result.status !== "done")
        throw new ServiceError("stop_failed");
    },
  });
  git = await createGit({
    dataDir: paths.engine,
    author: () => current.gitAuthor,
    preferences: (root) => gitPreferences(current, root),
    async saveAuthor(gitAuthor) {
      await settings.handlers.set({ gitAuthor });
    },
    machine:
      config.ai.mode === "external"
        ? desktopMachine(config.ai.homeDir, config.ai.terminalEnv)
        : undefined,
    gitPath: config.gitPath,
    async isTrusted(dir) {
      if (await isTrusted(dir)) return true;
      const grant = await engine.git.checkout(dir).catch(() => undefined);
      return !!grant && (await isTrusted(grant.trusted));
    },
    async copyOwner(dir) {
      return (await engine.copyOwner(dir)) ?? (await engine.git.checkout(dir))?.owner;
    },
    ...engine.git,
    async tasks() {
      const result = await engine.request({ type: "tasks" });
      if (result.type !== "tasks") throw new ServiceError("project_busy");
      return result.tasks;
    },
  });
  const forge = await createForge({
    sites: demo ? undefined : { vault },
    dir: join(root, demo ? "forge" : "forge-real"),
    home: config.ai.mode === "external" ? config.ai.homeDir : root,
    env: config.ai.mode === "external" ? config.ai.env : {},
    simulate: demo,
    projects,
    isTrusted,
    engine,
    git: git.handlers,
    preparePull: git.preparePull,
    prepareReplay: git.prepareReplay,
    gitPath: config.gitPath,
    exclusive: engine.git.exclusive,
  });
  const issuesFile = join(root, demo ? "issues-demo.json" : "issues.json");
  const issueService = createIssues({
    vault: demo ? undefined : vault,
    github: demo ? undefined : forge.request,
    openSite: demo ? undefined : forge.openIssues,
    engine: {
      subscribe: (fn) => engine.subscribe(fn),
      request: (input) => request(input, {}),
    },
    storage: {
      load: () => readJson(issuesFile, IssueData, emptyData(), signal),
      save: (data) => atomic(issuesFile, JSON.stringify(data)),
    },
    send: async (url, init) => {
      if (demo) throw new ServiceError("simulation_only");
      return fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, ...(init.signal ? [init.signal] : [])]),
      });
    },
  });
  const flows = createFlows({
    allowHooks: !policy?.disabled?.includes("network"),
    file: join(paths.engine, "flows.sqlite"),
    engine: {
      subscribe: (listener) => engine.subscribe(listener),
      request: (input) => request(input, {}),
    },
    clock: systemClock,
    trusted: async (dir) => known.has(dir) && (await isTrusted(dir)),
    exclusive: engine.git.exclusive,
    forge: forge.handlers,
    issues: issueService.handlers,
    vault: demo ? undefined : vault,
  });
  outside = outsideService({
    file: join(paths.engine, "outside.sqlite"),
    launch: {
      command: config.adapter.executable,
      args: [
        join(dirname(config.adapter.script), "cli.mjs"),
        ...(config.installed ? ["--olivercode-installed"] : []),
      ],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        ...(!config.installed
          ? { OLIVERCODE_DEV_PROFILE: root.split("olivercode-dev-").at(-1) ?? "" }
          : {}),
      },
    },
    enabled: () =>
      !disabledMcp &&
      (!policy?.clients || policy.clients.includes("cli")) &&
      (!policy?.expiresAt || policy.expiresAt > Date.now()),
    projects: () => [...known],
    trusted: async (dir) => known.has(dir) && (await isTrusted(dir)),
    agent: (dir) =>
      effectiveSettings(current, dir).agentId ?? [...available].find(([, ok]) => ok === true)?.[0],
    readReceipt: (id) => engine.readReceipt(id),
    request: (input) => request(input, {}),
  });
  const balanceFile = join(paths.engine, "balances.json");
  const balances = createBalances({
    initial: await readJson(balanceFile, BalanceFile, []),
    vault: demo ? undefined : vault,
    save: (items) => atomic(balanceFile, JSON.stringify(items)),
    allowNetwork: () =>
      !demo &&
      !policy?.disabled?.includes("network") &&
      (!policy?.expiresAt || policy.expiresAt > Date.now()),
    async official(agentId, refresh) {
      if (refresh) await request({ type: "refresh_quota", agentId, commandId: randomUUID() }, {});
      const result = await engine.request({ type: "agents" });
      return (
        (result.type === "agents"
          ? result.agents.find((a) => a.status.agentId === agentId)?.quota
          : undefined) ?? { kind: "unknown" }
      );
    },
  });
  const remote = createRemote({
    resources: async () => {
      const info = await capacity(current.health.protectLinux);
      return { ...info, parallel: current.health.parallel || info.recommended };
    },
    preferences: async (change, signal) => {
      if (change) {
        if (current.theme !== change.expected) throw new ServiceError("stale");
        checkAccess(policy, "settings", "set", { theme: change.theme });
        signal.throwIfAborted();
        await settings.handlers.set({ theme: change.theme });
      }
      return current.theme;
    },
    incoming: {
      engine,
      store: join(paths.engine, "incoming"),
      projects: join(root, "received"),
      gitPath: config.gitPath,
      allow: (id) => allowed(id) && available.get(id) === true,
      before: async () => {
        await health.beforeWrite();
      },
      async adopt(dir) {
        known.add(dir);
        saveIndex = saveIndex.catch(() => {}).then(() => atomic(index, JSON.stringify([...known])));
        await saveIndex;
      },
    },
    dataDir: paths.engine,
    webDir: join(dirname(config.adapter.script), "remote-web"),
    available: (dir, id) => known.has(dir) && available.get(id) === true,
    review: (task) => current.taskSettings?.[task.taskId]?.reviewUrl,
    reviews: async () => (await forge.handlers.links({})).links,
    picture: browser?.picture,
    noticeOptions: demo ? undefined : { vault, allow: (task) => allowsNotice(task, current) },
    engine,
    version: "0.1.0",
    terminal: terminal.handlers,
    async beforeFiles(task, path) {
      if (path !== undefined) relativeFile(path);
      if (!(await isTrusted(task.workDir))) throw new ServiceError("untrusted_project");
    },
    async beforeWrite(task) {
      beforeTurn(task.agentId);
      if (!(await isTrusted(task.projectDir)) || !(await isTrusted(task.workDir)))
        throw new ServiceError("untrusted_project");
      await health.beforeWrite();
    },
  });
  const services = {
    balances,
    outside,
    remote,
    computers: createComputers({
      ...peerOptions,
      controller: false,
      source: {
        engine,
        async before(task) {
          if (!(await isTrusted(task.workDir))) throw new ServiceError("untrusted_project");
          await health.beforeWrite();
        },
      },
      self: async () => (await remote.handlers.status({})).hostId,
    }),
    text,
    connect,
    usage,
    health,
    appearance: createAppearance(root, () => current, atomic),
    git,
    forge,
    issues: issueService,
    flows,
    delegates: engine.delegates,
    secrets: engine.secrets,
    vaults,
    schedules,
    settings,
    tools,
    setup,
    speech: createSpeech({
      dataDir: join(root, "speech"),
      executable: config.adapter.executable,
      worker: join(dirname(config.adapter.script), "speech.mjs"),
      preferences: () => current.voice,
      dropFillers: () => current.voice.dropFillers,
    }),
    files: createFiles({ scratchDir, isTrusted }),
    terminal,
  };
  async function checkDestination(parent: string, name: string, folders: string[] = []) {
    if (!parent || (await selectedFolder(parent, root)) !== parent)
      throw new ServiceError("folder_not_selected");
    if (![...folders, name].every(safePart)) throw new ServiceError("invalid_name");
    // A previously trusted but missing folder must never confer trust on a new download.
    const dest = join(parent, ...folders, name)
      .normalize("NFC")
      .toLowerCase();
    if ([...projects, ...known].some((dir) => inside(dest, dir.normalize("NFC").toLowerCase())))
      throw new ServiceError("folder_exists");
  }
  const issues = issueTools(services.issues.handlers, engine);
  appTools = () => ({
    connect:
      demo || disabledMcp
        ? undefined
        : {
            status: (input) => {
              checkAccess(policy, "connect", "status", input);
              return connect.handlers.status(input);
            },
            change: (input) => {
              checkAccess(policy, "connect", "change", input);
              return connect.handlers.change(input);
            },
          },
    computers: allowRemote(policy) ? services.computers.handlers : undefined,
    schedules: schedules.handlers,
    flows: flows.handlers,
    terminal,
    forge: forge.handlers,
    issues: issues.invoke,
    settings: {
      current: () => current,
      presets: presets.map((p) => p.id),
      save: (patch) => {
        checkAccess(policy, "settings", "set", patch);
        return settings.handlers.set(
          z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(patch))),
        );
      },
    },
    async project({ parent, name, git: useGit, url }, signal) {
      if (demo && url) throw new ServiceError("simulation_only");
      await checkDestination(parent, name);
      signal.throwIfAborted();
      const actionId = randomUUID();
      const cancel = () => void git.handlers.cancel({ actionId }).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await (url
          ? git.handlers.clone({ actionId, parent, name, url })
          : git.handlers.create({ actionId, parent, name, git: useGit }));
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  });
  const readLinks = () => settlementPolicy.refresh(async () => forge.handlers.links({}));
  const diagnostics = observe();
  const unsubscribe = [
    forge.subscribe((e) => {
      if (e.type === "links") void readLinks();
    }),
    settings.subscribe(() => health.refresh()),
    services.terminal.subscribe((event) => {
      if (event.type === "terminal") {
        if (event.terminal.running)
          terminals.set(event.terminal.terminalId, event.terminal.projectDir);
        else terminals.delete(event.terminal.terminalId);
      } else if (event.type === "closed") terminals.delete(event.terminalId);
    }),
    engine.subscribe((event) => {
      if (event.type === "agent") rememberAgent(event.status);
      if (event.type === "agent_removed") {
        available.delete(event.agentId);
        injection.delete(event.agentId);
      }
      if (event.type === "project") projects.add(event.projectDir);
      if (event.type === "task_deleted") health.observe(event.taskId);
      if (event.type === "task") {
        if (event.task.state === "failed") diagnostics.failedTask(event.task.reason);
        health.observe(event.task.taskId, event.task);
        projects.add(event.task.projectDir);
        projects.add(event.task.workDir);
      }
      emit({ service: "engine", event });
    }),
    ...Object.entries(services).map(([service, instance]) =>
      instance.subscribe((event) => {
        if (event.type === "closed") loginLocks.delete(event.terminalId);
        if (event.type === "terminal" && !event.terminal.running)
          loginLocks.delete(event.terminal.terminalId);
        // The UI inspects a newly installed agent immediately on "done".
        if (event.type === "install" && ["done", "failed", "cancelled"].includes(event.phase))
          void refreshAgents().catch(() => {});
        emit({ service: service as keyof typeof services, event });
      }),
    ),
  ];

  await readLinks();
  async function beginLogin(id: string, key: string, grants: Grants, logout = false) {
    if (!grants.login?.agentIds.includes(id)) throw new ServiceError("cancelled");
    if (
      loginLocks.has(key) ||
      [...loginLocks.values()].some((group) => grants.login?.agentIds.some((x) => group.has(x)))
    )
      throw new ServiceError("busy");
    loginLocks.set(key, new Set(grants.login.agentIds));
    try {
      for (const agentId of grants.login.agentIds) engine.cancelQuotaForAccount(agentId);
      await setup.rotateLogin(id, grants.login, logout);
      await refreshAgents();
    } catch (error) {
      loginLocks.delete(key);
      throw error;
    }
  }
  async function request(input: EngineRequest, grants: Grants): Promise<Response> {
    checkAccess(policy, "engine", "request", input);
    const changesLogin = !demo && (input.type === "login" || input.type === "logout");
    if (
      "commandId" in input &&
      !changesLogin &&
      !["stop", "cancel_login", "approve", "answer", "mark_read"].includes(input.type)
    ) {
      if (setup.installing()) throw new ServiceError("install_busy");
      if (loginLocks.size) {
        let id = "agentId" in input ? input.agentId : undefined;
        if (!id && "taskId" in input) {
          const tasks = await engine.request({ type: "tasks" });
          if (tasks.type === "tasks")
            id = tasks.tasks.find((t) => t.taskId === input.taskId)?.agentId;
        }
        if (id && [...loginLocks.values()].some((group) => group.has(id)))
          throw new ServiceError("busy");
      }
    }
    if (input.type === "create" && input.seedId) seeds.check(input.seedId);
    if (input.type === "inspect") await updating;
    await authorizeEnginePaths(input, known, grants.folder, isTrusted, async (taskId) => {
      const result = await engine.request({ type: "tasks" });
      return result.type === "tasks"
        ? result.tasks.find((task) => task.taskId === taskId)?.workDir
        : undefined;
    });
    if ("attachments" in input) {
      const source = input.type === "create" ? input.copy?.fromTaskId : undefined;
      let workDir = input.type === "create" && !source ? input.projectDir : undefined;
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
            workDir = result.tasks.find(
              (task) =>
                task.taskId === (source ?? input.taskId) &&
                (input.type !== "create" || task.projectDir === input.projectDir),
            )?.workDir;
        }
        if (!workDir || !(await isTrusted(workDir))) throw new ServiceError("untrusted_project");
        const target = await fileTarget(workDir, file.path, "folder");
        const info = await lstat(target.path);
        if (info.isFile() && info.size > 50 * 1024 * 1024) throw new ServiceError("file_too_large");
      }
    }
    if ("commandId" in input) await health.beforeWrite();
    if (changesLogin)
      await beginLogin(input.agentId, input.commandId, grants, input.type === "logout");
    const response = await engine
      .request(input)
      .finally(() => {
        if (changesLogin) loginLocks.delete(input.commandId);
      })
      .catch((error: unknown) => {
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
      services.speech.warm();
      balances.start();
      await refreshAgents();
      // A storage failure is surfaced on the page. Keep the engine usable.
      if (!signal.aborted) await schedules.start().catch(() => {});
      if (!signal.aborted) await flows.start();
      if (!signal.aborted && current.scratchCleanupDays && initial.type === "tasks") {
        const catalog = await schedules.handlers.list({}).catch(() => undefined);
        if (catalog && !catalog.damaged) {
          const used = new Set([
            ...tasks.flatMap((t) => [t.projectDir, t.workDir]),
            ...catalog.schedules.map((j) => j.projectDir),
            ...(await flows.handlers.list({})).flows.map((f) => f.projectDir),
            current.newTask.projectDir ?? "",
            ...Object.keys(current.projectSettings ?? {}),
            ...Object.keys(current.copies.projects ?? {}),
          ]);
          await scratch.clean(current.scratchCleanupDays, used, async (projectDir) => {
            if (signal.aborted) throw new Error("closed");
            if (!known.has(projectDir)) return;
            const result = await request(
              { type: "untrust", projectDir, commandId: crypto.randomUUID() },
              {},
            );
            if (result.type !== "receipt" || result.status !== "done")
              throw new Error("untrust_failed");
          });
        }
      }
    },
    current,
    tasks,
    seq: cursor.latestSeq,
    power: health.power,
    dispatch: diagnostics.instrument(async (call: Call, grants: Grants = {}) => {
      checkAccess(policy, call.service, call.method, call.input);
      if (call.service === "local") {
        if (call.method === "policy")
          return config.organization ?? { source: "none", path: "policy.json" };
        if (call.method === "diagnostics") return diagnostics.read();
        if (call.method === "backup") {
          await health.beforeWrite();
          return createBackup(file);
        }
        throw new ServiceError("invalid_service");
      }
      if (call.service === "speech" && call.method === "importModel") {
        if (!grants.folder) throw new ServiceError("folder_not_selected");
        await services.speech.importFrom(
          grants.folder,
          SpeechApi.methods.importModel.input.parse(call.input).model,
        );
        return { ok: true };
      }
      if (demo && call.service === "issues" && call.method === "connect")
        throw new ServiceError("simulation_only");
      if (call.service === "shell") throw new ServiceError("invalid_service");
      if (call.service === "connect") {
        if (demo && !["status", "skills", "change", "preferences"].includes(call.method))
          throw new ServiceError("simulation_only");
        if (call.method === "addFolder") {
          const { folder } = call.input as { folder: string };
          if (grants.folder !== folder || (await selectedFolder(folder, root)) !== folder)
            throw new ServiceError("folder_not_selected");
        }
      }
      if (call.service === "flows" && call.method === "answer") {
        const input = FlowsApi.methods.answer.input.parse(call.input);
        const { command } = input;
        if (
          command &&
          (grants.condition?.projectDir !== command.projectDir ||
            grants.condition.command !== command.command)
        )
          throw new ServiceError("access_denied");
        if (command) command.remember = !!grants.remember;
        return invoke(flows.handlers, { ...call, input });
      }
      if (call.service === "schedules" && call.method === "save") {
        const {
          schedule: { condition, projectDir },
        } = SchedulesApi.methods.save.input.parse(call.input);
        if (
          condition &&
          (grants.condition?.command !== condition ||
            grants.condition.projectDir !== projectDir ||
            !(await isTrusted(projectDir)))
        )
          throw new ServiceError("access_denied");
      }
      if (call.service === "engine") return request(call.input as EngineRequest, grants);
      if (call.service === "git" && (call.method === "clone" || call.method === "create")) {
        const { parent, name, organized, url } = call.input as {
          parent: string;
          name: string;
          organized?: boolean;
          url?: string;
        };
        if (grants.folder !== parent) throw new ServiceError("folder_not_selected");
        await checkDestination(parent, name, organized && url ? downloadFolders(url) : []);
        return invoke(git.handlers, call);
      }
      if (call.service === "terminal" && call.method === "login" && demo)
        throw new ServiceError("simulation_only");
      if (call.service === "terminal" && call.method === "login") {
        const { agentId, terminalId } = call.input as { agentId: string; terminalId: string };
        await beginLogin(agentId, terminalId, grants);
        try {
          return await invoke(services.terminal.handlers, call);
        } catch (error) {
          loginLocks.delete(terminalId);
          throw error;
        }
      }
      if (call.service === "tools" && call.method === "prepare") {
        const result = (await invoke(tools.handlers, call)) as Awaited<
          ReturnType<typeof tools.handlers.prepare>
        >;
        await seeds.prepared(result.seedId);
        return result;
      }
      if (call.service === "files" && call.method === "makeScratch") {
        const result = (await invoke(services.files.handlers, call)) as { projectDir: string };
        await scratch.record(result.projectDir).catch(() => {});
        return result;
      }
      if (call.service === "files" || call.service === "terminal") {
        const { projectDir } = call.input as { projectDir?: string };
        if (projectDir && (call.service === "files" || call.method === "create")) {
          const token = { root: projectDir };
          opening.add(token);
          try {
            if (call.method !== "closePreview" && !(await isTrusted(projectDir)))
              throw new ServiceError("untrusted_project");
            return await invoke(services[call.service].handlers, call);
          } finally {
            opening.delete(token);
          }
        }
        if (projectDir && !(await isTrusted(projectDir)))
          throw new ServiceError("untrusted_project");
      }
      if (call.service === "setup") {
        if (demo && call.method === "install") throw new ServiceError("simulation_only");
        if (
          loginLocks.size &&
          ["install", "testModel", "configure", "addAccount", "removeCustom", "refresh"].includes(
            call.method,
          )
        )
          throw new ServiceError("busy");
        if (call.method === "configure" && grants.login) {
          const { agentId } = call.input as { agentId: string };
          const current = await setup.handlers.loginImpact({ agentId });
          if (!isDeepStrictEqual(current, grants.login)) throw new ServiceError("plan_expired");
        }
        if (
          grants.argumentsConfirmed &&
          (call.method === "configure" || call.method === "addCustom") &&
          call.input &&
          typeof call.input === "object"
        )
          confirmedArguments.add(call.input);
        const result = await invoke(setup.handlers, call);
        if (call.method === "refresh") await refreshAgents();
        if (
          call.method === "status" ||
          call.method === "refresh" ||
          call.method === "checkUpdates"
        ) {
          const info = result as Awaited<ReturnType<typeof setup.handlers.status>>;
          return {
            ...info,
            agents: [
              ...(demo && allowed("test")
                ? [
                    {
                      agentId: "test",
                      name: "模拟 AI",
                      version: "1.0.0",
                      source: "builtin",
                      enabled: true,
                      state: "ready",
                    },
                  ]
                : []),
              ...info.agents.filter((a) => allowed(a.agentId)),
            ],
          };
        }
        if (call.method === "install") await updating;
        if (
          [
            "refresh",
            "configure",
            "addCustom",
            "addAccount",
            "testModel",
            "removeCustom",
            "test",
          ].includes(call.method)
        )
          await refreshAgents();
        return result;
      }
      return invoke(services[call.service].handlers, call);
    }),
    async close() {
      diagnostics.close();
      const results = await Promise.allSettled([
        saveIndex,
        services.outside.close(),
        balances.close(),
        services.computers.close(),
        services.remote.close(),
        health.close(),
        usage.close(),
        schedules.close(),
        flows.close(),
        services.issues.close(),
        services.text.close(),
        vaults.close(),
        settings.close(),
        forge.close(),
        connect.close(),
        services.appearance.close(),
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
