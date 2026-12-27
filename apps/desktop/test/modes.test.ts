import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openEngine } from "@olivercode/engine";
import type { MessageBoxOptions } from "electron";
import { modePaths } from "../src/config.ts";
import { createModeSwitch, readRealAI, rememberMode } from "../src/modes.ts";
import { modeSeeds } from "../src/seeds.ts";

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-mode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("the legacy database keeps simulated tasks and trust out of the other database", async (t) => {
  const dir = await realpath(await temp(t));
  const projectDir = join(dir, "project");
  await mkdir(projectDir);
  const simulation = modePaths(dir, "simulation");
  const other = modePaths(dir, "external");
  assert.equal(simulation.engine, join(dir, "engine"));
  assert.equal(simulation.selected, join(dir, "selected.json"));
  assert.notEqual(other.selected, simulation.selected);
  const open = (dataDir: string) =>
    openEngine({
      dataDir,
      gitPath: join(dir, "no-executable"),
      agents: new Map(),
    });
  const first = await open(simulation.engine);
  let taskId: string;
  try {
    await first.importConversation({
      sourceId: "fixture",
      agentId: "test",
      projectDir,
      messages: [{ role: "user", text: "模拟历史", at: 1 }],
    });
    await first.request({ type: "trust", projectDir, commandId: "trusted" });
    const history = await first.request({ type: "tasks" });
    assert.ok(history.type === "tasks" && history.tasks[0]);
    taskId = history.tasks[0].taskId;
  } finally {
    await first.close();
  }
  const second = await open(other.engine);
  try {
    const history = await second.request({ type: "tasks" });
    assert.ok(history.type === "tasks" && !history.tasks.length);
    const project = await second.request({ type: "project", projectDir });
    assert.ok(project.type === "project" && !project.trusted);
    await assert.rejects(second.request({ type: "conversation", taskId }));
  } finally {
    await second.close();
  }
  const restored = await open(simulation.engine);
  try {
    const history = await restored.request({ type: "tasks" });
    assert.ok(history.type === "tasks" && history.tasks[0]?.taskId === taskId);
    const project = await restored.request({ type: "project", projectDir });
    assert.ok(project.type === "project" && project.trusted);
  } finally {
    await restored.close();
  }
});

test("only a valid, private choice is remembered independently of preferences", async (t) => {
  const dir = await temp(t);
  const path = join(dir, "ai-mode.json");
  await writeFile(join(dir, "settings.json"), '{"realAI":true}');
  assert.equal(await readRealAI(dir), false);
  for (const data of ["true", "{", '{"realAI":true}', '{"version":1,"realAI":true,"extra":1}']) {
    await writeFile(path, data);
    assert.equal(await readRealAI(dir), false);
  }
  await rememberMode(dir, true);
  assert.equal(await readRealAI(dir), true);
  await link(path, join(dir, "duplicate"));
  assert.equal(await readRealAI(dir), false);
  await rememberMode(dir, false);
  assert.equal(await readRealAI(dir), false);
});

// No Electron, providers, real user directory or adapter code in this harness.
function fixture(enabled = false, count = 0) {
  const events: string[] = [];
  const prompts: MessageBoxOptions[] = [];
  const hooks = {
    current: () => enabled,
    available: () => true,
    count: () => count,
    async prompt(options: MessageBoxOptions) {
      prompts.push(options);
      return { response: 1 };
    },
    async stop() {
      events.push("stop");
    },
    async start(value: boolean) {
      events.push(`start ${value}`);
      enabled = value;
    },
    async remember(value: boolean) {
      events.push(`save ${value}`);
    },
    async reload() {
      events.push("reload");
    },
    failed(recovered: boolean) {
      events.push(`fallback ${recovered}`);
    },
  };
  return { hooks, events, prompts };
}

test("enabling requires native consent, cancellation and developer mode cannot switch", async () => {
  const { hooks, events, prompts } = fixture();
  const request = createModeSwitch(true, {
    ...hooks,
    async prompt(options) {
      prompts.push(options);
      return { response: 0 };
    },
  });
  await assert.rejects(request.change(true), /cancelled/);
  await assert.rejects(createModeSwitch(false, hooks).change(true), /unsupported/);
  await request.change(false);
  assert.deepEqual(events, []);
  assert.equal(prompts.length, 1);
  const [dialog] = prompts;
  assert.equal(dialog?.defaultId, 0);
  assert.equal(dialog?.cancelId, 0);
  assert.equal(dialog?.buttons?.[0], "取消");
  assert.match(dialog?.detail ?? "", /Codex.*Claude Code.*自己的账号和额度/);
});

test("one approval covers unfinished work, a new engine starts only after the old one stops", async () => {
  const { hooks, prompts, events } = fixture(false, 2);
  const modes = createModeSwitch(true, hooks);
  await modes.change(true);
  assert.deepEqual(events, ["stop", "start true", "save true", "reload"]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]?.detail ?? "", /2 个任务.*切回来可以接着做/);
  await modes.change(false);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]?.detail ?? "", /2 个任务/);
  assert.deepEqual(events.slice(-4), ["stop", "save false", "start false", "reload"]);
});

test("switching back is immediate when idle, cancellation preserves active work", async () => {
  const idle = fixture(true);
  await createModeSwitch(true, idle.hooks).change(false);
  assert.deepEqual(idle.prompts, []);
  assert.deepEqual(idle.events, ["stop", "save false", "start false", "reload"]);
  const active = fixture(true, 1);
  await assert.rejects(
    createModeSwitch(true, {
      ...active.hooks,
      prompt: async () => ({ response: 0 }),
    }).change(false),
    /cancelled/,
  );
  assert.deepEqual(active.events, []);
});

test("stale consent after a navigation, an additional task or shutdown has no effect", async () => {
  for (const reason of ["navigation", "new task", "shutdown"]) {
    const { hooks, events } = fixture();
    const dialog = Promise.withResolvers<{ response: number }>();
    const modes = createModeSwitch(true, {
      ...hooks,
      prompt: () => dialog.promise,
      available: () => hooks.available(),
      count: () => hooks.count(),
    });
    const pending = modes.change(true);
    await assert.rejects(modes.change(true), /busy/);
    if (reason === "navigation") hooks.available = () => false;
    if (reason === "new task") hooks.count = () => 1;
    if (reason === "shutdown") await modes.close();
    dialog.resolve({ response: 1 });
    await assert.rejects(pending, /busy/);
    assert.deepEqual(events, []);
  }
});

test("shutdown during worker close cannot start a replacement", async () => {
  const { hooks, events } = fixture(true);
  const stopped = Promise.withResolvers<void>();
  const modes = createModeSwitch(true, { ...hooks, stop: () => stopped.promise });
  const request = modes.change(false);
  const closing = modes.close();
  stopped.resolve();
  await Promise.all([request, closing]);
  assert.deepEqual(events, ["save false"]);
});

test("an unavailable target falls back to simulation without saving an enabled flag", async () => {
  const { hooks, events } = fixture();
  await createModeSwitch(true, {
    ...hooks,
    async start(value) {
      if (value) throw new Error("unavailable");
      await hooks.start(value);
    },
  }).change(true);
  assert.deepEqual(events, [
    "stop",
    "stop",
    "save false",
    "start false",
    "fallback true",
    "reload",
  ]);
});

test("both modes share tools but cannot resolve or sweep the other database's prepared copies", async (t) => {
  const root = await temp(t);
  const first = randomUUID();
  const second = randomUUID();
  const copies = new Set<string>([first, second]);
  const tools = {
    listSeeds: async () => [...copies],
    resolveSeed: async () => {
      throw new Error("must never resolve a foreign seed");
    },
    releaseSeed: async (id: string) => {
      copies.delete(id);
    },
  };
  const real = await modeSeeds(root, true, tools);
  await real.prepared(second);
  assert.deepEqual(await real.listSeeds(), [second]);
  await assert.rejects(real.releaseSeed(first), /seed_unavailable/);
  const demo = await modeSeeds(root, false, tools);
  assert.deepEqual(await demo.listSeeds(), [first]);
  assert.throws(() => demo.check(second), /seed_unavailable/);
  await assert.rejects(demo.resolveSeed(second), /seed_unavailable/);
  await assert.rejects(demo.releaseSeed(second), /seed_unavailable/);
  await demo.releaseSeed(first);
  const reopened = await modeSeeds(root, true, tools);
  assert.deepEqual(await reopened.listSeeds(), [second]);
  await reopened.releaseSeed(second);
  assert.deepEqual([...copies], []);
});
