import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type EngineEvent, type ProjectAction, Task, TerminalApi } from "@olivercode/contracts";
import { candidates, preview } from "../src/actions.ts";
import { createTerminals, loginShell } from "../src/index.ts";

// Without these PowerShell needs half a minute to start.
const standard = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(?:windir|systemdrive|comspec|pathext|temp|tmp|psmodulepath|programdata|programfiles|localappdata|appdata)$/i.test(
      key,
    ),
  ),
);
export async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "操作 空格-")));
  const workDir = join(root, "副本");
  await mkdir(workDir);
  const projectDir = join(root, "原件");
  await mkdir(projectDir);
  const task = Task.parse({
    taskId: "a",
    workDir,
    projectDir,
    agentId: "test",
    turnId: "t",
    state: "completed",
    createdAt: 1,
    updatedAt: 1,
    quota: { kind: "unknown" },
    workspace: { kind: "copy", method: "files", state: "ready" },
  });
  let push: (event: EngineEvent) => void = () => {};
  const actions: ProjectAction[] = [];
  const shell = process.platform === "win32" ? loginShell() : { file: "/bin/sh", args: [] };
  const service = createTerminals({
    tasks: [task],
    isTrusted: (dir) => dir === workDir,
    dataDir: root,
    demo: true,
    engine: {
      async request(input) {
        assert.ok(input.type === "project" && input.projectDir === projectDir);
        return {
          type: "project",
          actions,
          projectDir,
          trusted: true,
          pinned: false,
          missing: false,
          recoveryPending: false,
        };
      },
      subscribe(listener) {
        push = listener;
        return () => {};
      },
    },
    shell: {
      ...shell,
      env: {
        ...(process.platform === "win32" ? standard : {}),
        HOME: root,
        USERPROFILE: root,
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
      },
    },
  });
  t.after(async () => {
    await service.close();
    await rm(root, { force: true, recursive: true, maxRetries: 5 });
  });
  return {
    api: service.handlers,
    actions,
    workDir,
    projectDir,
    at: { taskId: "a", projectDir: workDir },
    update: (patch: Partial<Task>) =>
      push({ type: "task", at: 1, seq: 1, task: { ...task, ...patch } }),
    remove: () => push({ type: "task_deleted", at: 2, seq: 2, taskId: task.taskId }),
  };
}
const run = { terminalId: "t", cols: 90, rows: 20 };
const node =
  process.platform === "win32"
    ? `& '${process.execPath.replaceAll("'", "''")}'`
    : `'${process.execPath.replaceAll("'", "'\\''")}'`;
test("项目文件仅候选，拒绝硬链接、坏命令和外站，包脚本含前后钩子，修改后同意作废", async (t) => {
  const { api, actions, workDir, projectDir, at } = await fixture(t);
  const path = join(workDir, "package.json");
  await writeFile(
    path,
    JSON.stringify({
      scripts: {
        dev: "echo ok",
        predev: "echo prepare",
        postdev: "echo after",
        "-a": "echo bad",
        bad: "echo\nexit",
      },
    }),
  );
  await writeFile(
    join(workDir, ".olivercode.json"),
    JSON.stringify({
      actions: [
        { name: "危险", command: "echo \u202eevil" },
        { name: "含口令", command: "tool --password=example" },
        { name: "外站", command: "echo", previewUrl: "https://example.org" },
      ],
    }),
  );
  await writeFile(join(projectDir, "outer"), JSON.stringify({ scripts: { missing: "echo bad" } }));
  await link(join(projectDir, "outer"), join(workDir, "t3.json"));
  const list = candidates(workDir);
  assert.equal(list.invalid, true);
  assert.deepEqual(
    list.actions.map((a) => a.name),
    ["dev", "predev", "postdev"],
  );
  assert.equal(preview("https://[::1]:1234/a?q=1#part"), "https://[::1]:1234/a?q=1#part");
  for (const value of [
    "https://localhost:3000/a?access_token=example",
    "http://localhost:99@evil",
    "http://localhost/x\n",
    "http://[::1]:0",
    "file:///tmp",
  ])
    assert.equal(preview(value), undefined);
  await assert.rejects(api.candidates({ ...at, projectDir }), /task_changed/);
  await rm(join(workDir, "t3.json"));
  const action = (await api.candidates(at)).actions[0];
  assert.ok(action);
  actions.push(action);
  const plan = await api.planAction({ ...at, actionId: action.actionId });
  assert.equal(plan.workDir, workDir);
  assert.deepEqual(
    plan.scripts?.map((s) => s.command),
    ["echo prepare", "echo ok", "echo after"],
  );
  assert.equal(
    TerminalApi.methods.runAction.input.safeParse({ ...run, planId: plan.planId, command: "bad" })
      .success,
    false,
  );
  await writeFile(path, JSON.stringify({ scripts: { dev: "echo changed" } }));
  await assert.rejects(api.runAction({ ...run, planId: plan.planId }), /action_changed/);
  await assert.rejects(api.runAction({ ...run, planId: plan.planId }), /action_changed/);
  assert.equal((await api.list({})).terminals.length, 0);
});

test("目录、设置变化和重复点击会阻止运行，只在副本启动，收好只停指定操作", async (t) => {
  const { api, actions, workDir, projectDir, at, update, remove } = await fixture(t);
  await writeFile(
    join(workDir, "run.cjs"),
    'require("node:fs").writeFileSync(process.argv[2], "ok");console.log("example");setInterval(()=>{},1000)',
  );
  const command = `${node} run.cjs marker`;
  actions.push({ actionId: "dev", command, name: "启动", stopOnSettle: true, openPreview: false });
  const plan = (actionId = "dev") => api.planAction({ ...at, actionId });
  const start = (planId: string, terminalId = "t") => api.runAction({ ...run, planId, terminalId });
  const first = await plan();
  actions[0] = { ...first.action, command: "changed" };
  await assert.rejects(start(first.planId), /action_changed/);
  actions[0] = first.action;
  const second = await plan();
  update({ workDir: projectDir });
  await assert.rejects(start(second.planId), /action_changed|task_changed/);
  update({});
  const pending = start((await plan()).planId);
  update({ box: "settled" });
  await assert.rejects(pending, /action_changed/);
  update({});
  assert.equal((await api.list({})).terminals.length, 0);
  await api.keepHistory({ ...at, enabled: true });
  await start((await plan()).planId);
  await assert.rejects(start((await plan()).planId, "duplicate"), /action_running/);
  actions.push({
    ...first.action,
    stopOnSettle: false,
    actionId: "keep",
    command: `${node} run.cjs keep`,
  });
  await start((await plan("keep")).planId, "keep");
  for (
    let i = 0;
    i < 1200 && (!existsSync(join(workDir, "keep")) || !existsSync(join(workDir, "marker")));
    i++
  )
    await delay(25);
  assert.equal(await readFile(join(workDir, "marker"), "utf8"), "ok");
  assert.equal(existsSync(join(projectDir, "marker")), false);
  update({ box: "settled" });
  for (let i = 0; i < 1200 && (await api.list({})).terminals.length > 1; i++) await delay(25);
  assert.deepEqual(
    (await api.list({})).terminals.map((s) => s.terminalId),
    ["keep"],
  );
  remove();
  await assert.rejects(api.history(at), /task_changed/);
  for (let i = 0; i < 1200 && (await api.list({})).terminals.length; i++) await delay(25);
  assert.deepEqual((await api.list({})).terminals, []);
});

test("无输出的专属操作也能列出监听端口，发现期间没有任何连接，停止前再核对归属", async (t) => {
  const { api, actions, workDir, at } = await fixture(t);
  await writeFile(
    join(workDir, "silent.cjs"),
    `
    const fs=require("node:fs");
    const s=require("node:net").createServer(c=>{ fs.writeFileSync("connected","yes"); c.destroy() });
    s.listen(0,"127.0.0.1",()=>fs.writeFileSync("port", String(s.address().port)));
  `,
  );
  actions.push({
    actionId: "silent",
    command: `${node} silent.cjs`,
    name: "静默",
    openPreview: false,
  });
  const { planId } = await api.planAction({ ...at, actionId: "silent" });
  const { instance } = await api.runAction({ ...run, planId });
  assert.ok(instance);
  const current = async () => (await api.list({})).terminals[0]?.services?.[0];
  for (let i = 0; i < 1200 && !(await current()); i++) await delay(25);
  const info = await current();
  assert.ok(info?.stopId);
  assert.equal(info.port, Number(await readFile(join(workDir, "port"), "utf8")));
  assert.equal(info.url, undefined);
  assert.equal(info.source, "listener");
  assert.equal(existsSync(join(workDir, "connected")), false);
  const key = { terminalId: run.terminalId, instance };
  await assert.rejects(api.stopService({ ...key, stopId: "stale" }), /service_changed/);
  await api.stopService({ ...key, stopId: info.stopId });
  assert.equal((await api.list({})).terminals.length, 0);
});
