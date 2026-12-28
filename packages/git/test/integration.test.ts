import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { EngineEvent, GitApi, type Request, Response } from "@olivercode/contracts";
import { assemble } from "../../../apps/desktop/src/assembly.ts";
import { engineEnvironment } from "../../../apps/desktop/src/config.ts";
import { gitPath, temporary } from "../../engine/test/fixture.ts";

test("桌面把 Windows 启动路径传到准备命令所在的引擎，保留隔离的主目录", () => {
  const paths = {
    WINDIR: "C:\\Windows",
    SystemDrive: "C:",
    ProgramData: "C:\\ProgramData",
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    PSModulePath: "C:\\Windows\\Modules;D:\\模块",
  };
  const env = engineEnvironment("engine", {
    ...paths,
    HOME: "host",
    SAMPLE_TOKEN: "dummy",
    NODE_OPTIONS: "dummy",
    PSModulePathSecret: "dummy",
  });
  assert.deepEqual(env, {
    ...paths,
    HOME: "engine",
    USERPROFILE: "engine",
    XDG_CONFIG_HOME: "engine",
  });
});

async function desktop(t: TestContext) {
  const { root, cleanup } = temporary(t);
  const parent = await realpath(join(root, "project"));
  const dataDir = join(root, "app"),
    builtinDir = join(root, "tools");
  for (const dir of [dataDir, builtinDir]) await mkdir(dir);
  const events: EngineEvent[] = [];
  const app = await assemble(
    {
      dataDir,
      builtinDir,
      gitPath,
      ai: { mode: "simulation" },
      adapter: {
        id: "test",
        executable: process.execPath,
        script: fileURLToPath(new URL("../../testing-agent/src/child.ts", import.meta.url)),
      },
    },
    (push) => {
      if (push.service === "engine") events.push(EngineEvent.parse(push.event));
    },
    new AbortController().signal,
  );
  assert.ok(app);
  cleanup.defer(() => app.close());
  const command = async (input: Request) =>
    Response.parse(
      await app.dispatch(
        { service: "engine", method: "request", input },
        input.type === "trust" ? { folder: input.projectDir } : {},
      ),
    );
  const trust = (projectDir: string) =>
    command({ type: "trust", projectDir, commandId: randomUUID() });
  const wait = async (id: string, state: string) => {
    const task = () => events.findLast((e) => e.type === "task" && e.task.taskId === id);
    await t.waitFor(
      () => {
        const current = task();
        assert.equal(current?.type === "task" && current.task.state, state);
      },
      { timeout: 30000, interval: 20 },
    );
    const value = task();
    assert.ok(value?.type === "task");
    return value.task;
  };
  const workDir = join(parent, "仓库");
  const create = {
    service: "git",
    method: "create",
    input: { parent, name: "仓库", git: true, actionId: randomUUID() },
  } as const;
  await assert.rejects(app.dispatch(create), { code: "folder_not_selected" });
  await app.dispatch(create, { folder: parent });
  const git = (method: keyof typeof GitApi.methods, input: object) =>
    app.dispatch({ service: "git", method, input });
  await assert.rejects(git("status", { workDir }), { code: "untrusted_project" });
  await trust(workDir);
  const run = (...args: string[]) =>
    execFileSync(
      gitPath,
      ["-c", "gc.auto=0", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd: workDir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          HOME: parent,
          USERPROFILE: parent,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_ALLOW_PROTOCOL: "file",
        },
      },
    ).trim();
  await writeFile(
    join(workDir, "t3.json"),
    JSON.stringify({ scripts: [{ command: "echo ready > ready.txt", runOnWorktreeCreate: true }] }),
  );
  run("add", "t3.json");
  run("commit", "-qm", "起点");
  return { workDir, command, wait, trust, git, run };
}

test("选择父文件夹后要另行信任，兄弟子目录有任务时禁止改仓库", async (t) => {
  const { workDir, command, wait, trust, git, run } = await desktop(t);
  const [a, b] = [join(workDir, "a"), join(workDir, "b")];
  for (const path of [a, b]) {
    await mkdir(path);
    await trust(path);
  }
  await command({
    type: "create",
    commandId: "start",
    taskId: "T",
    projectDir: a,
    agentId: "test",
    text: "模拟",
  });
  await wait("T", "awaiting_approval");
  const input = { workDir: b, move: { kind: "create", name: "dev", switchTo: true } };
  const plan = GitApi.methods.branchPlan.output.parse(await git("branchPlan", input));
  assert.equal(plan.affected[0]?.taskId, "T");
  assert.equal(plan.affected[0]?.busy, true);
  assert.equal(plan.root, workDir);
  await assert.rejects(
    git("applyBranch", { workDir: b, planId: plan.planId, version: plan.version }),
    { code: "project_busy" },
  );
  assert.equal(run("branch", "--show-current"), "main");
  await command({ type: "stop", commandId: "stop", taskId: "T" });
  await wait("T", "stopped");
  const next = GitApi.methods.branchPlan.output.parse(await git("branchPlan", input));
  await git("applyBranch", { workDir: b, planId: next.planId, version: next.version });
  assert.equal(run("branch", "--show-current"), "dev");
});
test("经确认的命令在副本开工前运行，只执行一次，原文件夹不变", async (t) => {
  const { workDir, command, wait, git, run } = await desktop(t);
  const suggest = GitApi.methods.preparations.output.parse(
    await git("preparations", { workDir, copy: true }),
  );
  const plan = suggest.candidates[0];
  assert.ok(plan);
  const start = (id: string) =>
    command({
      type: "create",
      commandId: id,
      taskId: id,
      agentId: "test",
      projectDir: workDir,
      text: "模拟",
      copy: { setupPlanId: plan.planId },
    });
  await start("A");
  const task = await wait("A", "awaiting_approval");
  assert.notEqual(task.workDir, workDir);
  assert.ok((await readFile(join(task.workDir, "ready.txt"))).length);
  await assert.rejects(readFile(join(workDir, "ready.txt")), { code: "ENOENT" });
  const status = GitApi.methods.status.output.parse(await git("status", { workDir: task.workDir }));
  assert.ok(status.kind === "git" && status.branch?.startsWith("olivercode/"));
  assert.equal(run("branch", "--show-current"), "main");
  await command({ type: "stop", commandId: "stop", taskId: "A" });
  await wait("A", "stopped");
  const preview = GitApi.methods.commitPlan.output.parse(
    await git("commitPlan", { workDir: task.workDir, taskId: "A" }),
  );
  assert.ok(preview.files.some((f) => f.path === "ready.txt"));
  await start("B");
  const failed = await wait("B", "failed");
  assert.equal(failed.reason, "prepare_failed");
});

test("同一任务的嵌套仓库逐库核对，第二份过期不影响第一份提交", async (t) => {
  const { workDir, command, wait, git, run } = await desktop(t);
  for (const name of ["前台", "后台"]) {
    await mkdir(join(workDir, name));
    run("-C", name, "init", "-q", "-b", "main");
    await writeFile(join(workDir, name, "价格"), "原价");
    run("-C", name, "add", ".");
    run("-C", name, "commit", "-qm", "首次");
  }
  await command({
    type: "create",
    commandId: "multi",
    taskId: "multi",
    agentId: "test",
    projectDir: workDir,
    copy: {},
    text: "两边都加上会员价",
  });
  const task = await wait("multi", "awaiting_approval");
  const dirs = ["前台", "后台"].map((n) => join(task.workDir, n));
  for (const dir of dirs) await writeFile(join(dir, "价格"), "会员价");
  await command({ type: "stop", commandId: "stop", taskId: "multi" });
  await wait("multi", "stopped");
  const plans = [];
  for (const dir of dirs) {
    const plan = GitApi.methods.commitPlan.output.parse(
      await git("commitPlan", { workDir: dir, taskId: "multi" }),
    );
    assert.equal(plan.files[0]?.origin, "task");
    plans.push({
      workDir: dir,
      planId: plan.planId,
      version: plan.version,
      message: "会员价",
      picks: [{ path: "价格", version: "whole" }],
      author: { name: "Test", email: "test@example.invalid" },
    });
  }
  const [front, back] = plans;
  assert.ok(front && back);
  await writeFile(join(back.workDir, "价格"), "人工修改");
  const result = GitApi.methods.commit.output.parse(await git("commit", front));
  assert.equal(result.indexState, "synced");
  await assert.rejects(git("commit", back), { code: "stale_plan" });
  assert.equal(run("-C", front.workDir, "log", "-1", "--format=%s"), "会员价");
  assert.equal(run("-C", back.workDir, "log", "-1", "--format=%s"), "首次");
  assert.equal(await readFile(join(workDir, "前台", "价格"), "utf8"), "原价");
});
