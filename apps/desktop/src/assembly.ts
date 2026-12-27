import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { type AgentFactory, acpFactory } from "@olivercode/agents";
import {
  AppSettings,
  type Project,
  type Request,
  type Response,
  ServiceError,
  type Task,
} from "@olivercode/contracts";
import { openEngine } from "@olivercode/engine";
import type { Script, Step } from "@olivercode/testing-agent";
import { z } from "zod";
import { adapterEnvironment, type Runtime } from "./config.ts";
import { type Factories, temporaryFactories } from "./pending.ts";
import { fileTarget, inside, localPath } from "./policy.ts";
import { atomic, createSettings, readJson } from "./storage.ts";
import type { Grants } from "./transport.ts";
import { type Call, invoke, type Push } from "./wire.ts";

async function simulation(config: Runtime, scratchDir: string): Promise<AgentFactory> {
  const { adapter, dataDir } = config;
  async function create(scratch: boolean) {
    const dir = join(dataDir, scratch ? "simulation-scratch" : "simulation");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const steps: Step[] = scratch
      ? [
          { op: "tool" },
          { op: "permission", title: "写入「模拟结果.txt」？", input: { path: "模拟结果.txt" } },
          { op: "write", name: "模拟结果.txt", text: "模拟任务已完成。\r\n" },
          { op: "text", text: "写好了。" },
        ]
      : [{ op: "text", text: "模拟任务已完成，没有改动文件。" }];
    const script: Script = { turns: Array.from({ length: 100 }, () => steps) };
    await atomic(join(dir, "script.json"), JSON.stringify(script));
    return acpFactory({
      id: adapter.id,
      command: adapter.executable,
      args: [adapter.script, dir],
      env: adapterEnvironment(dir),
      stopMs: 350,
      requestMs: 3000,
    });
  }
  const demo = await create(true);
  const noop = await create(false);
  return (cwd, emit) => (inside(scratchDir, cwd) ? demo : noop)(cwd, emit);
}

export async function assemble(
  config: Runtime,
  emit: (push: Push) => void,
  factories: Factories = temporaryFactories,
) {
  const root = config.dataDir;
  const scratchDir = join(root, "scratch");
  const settings = await createSettings(root);
  const current = AppSettings.parse(await settings.handlers.get({}));
  const agent = await simulation(config, scratchDir);
  const engine = await openEngine({
    dataDir: join(root, "engine"),
    gitPath: config.gitPath,
    agents: new Map([["test", agent]]),
    maxFileBytes: current.maxFileMegabytes * 1024 * 1024,
    snapshotRetentionDays: current.keepBackupsDays || Number.MAX_SAFE_INTEGER,
  });

  const index = join(root, "selected.json");
  const known = new Set(await readJson(index, z.array(z.string()), []));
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
    return known.has(dir) && (await realpath(dir)) === dir && (await project(dir)).trusted;
  }

  const { createFiles, createTerminals, createTools, createSetup } = factories;
  const services = {
    settings,
    files: await createFiles({ scratchDir, isTrusted }),
    terminal: await createTerminals({ isTrusted }),
    tools: await createTools({
      dataDir: join(root, "tools"),
      builtinDir: resolve(import.meta.dirname, "../../../tools"),
    }),
    setup: await createSetup({ dataDir: join(root, "setup") }),
  };
  const unsubscribe = [
    engine.subscribe((event) => emit({ service: "engine", event })),
    ...Object.entries(services).map(([service, instance]) =>
      instance.subscribe((event) => emit({ service: service as keyof typeof services, event })),
    ),
  ];

  async function request(input: Request, grants: Grants): Promise<Response> {
    if ("projectDir" in input && input.projectDir) {
      const dir = input.projectDir;
      const chosen = grants.folder === dir && (input.type === "project" || input.type === "trust");
      if (!chosen && !known.has(dir)) throw new ServiceError("folder_not_selected");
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
    let response: Response;
    try {
      response = await engine.request(input);
    } catch (error) {
      // Remove after line 1 implements the two queries AppStore uses at startup.
      if (!(error instanceof Error) || error.message !== "not_implemented") throw error;
      if (input.type === "groups") return { type: "groups", groups: [] };
      if (input.type !== "projects") throw error;
      const projects: Project[] = [];
      for (const dir of known) {
        const item = await project(dir).catch(() => undefined);
        if (item) projects.push(item);
      }
      return { type: "projects", projects };
    }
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
    current,
    tasks,
    seq: cursor.latestSeq,
    async dispatch(call: Call, grants: Grants = {}) {
      if (call.service === "shell") throw new ServiceError("invalid_service");
      if (call.service === "engine") return request(call.input as Request, grants);
      if (call.service === "files" || call.service === "terminal") {
        const { projectDir } = call.input as { projectDir?: string };
        if (projectDir && !(await isTrusted(projectDir)))
          throw new ServiceError("untrusted_project");
      }
      return invoke(services[call.service].handlers, call);
    },
    async close() {
      const results = await Promise.allSettled([
        engine.close(),
        saveIndex,
        ...Object.values(services).map((instance) => instance.close()),
      ]);
      for (const off of unsubscribe) off();
      if (results.some((r) => r.status === "rejected")) throw new ServiceError("close_failed");
    },
  };
}
