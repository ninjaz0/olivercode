import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { materializeMember, memberOf } from "@olivercode/snapshots";
import { pathKey } from "../src/paths.ts";
import { sqlite } from "../src/store.ts";
import { fixture, gitPath } from "./fixture.ts";

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const write = (dir: string, file: string, data: string | Buffer) =>
  writeFileSync(join(dir, file), data);
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    gitPath,
    [
      "-c",
      "commit.gpgSign=false",
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "user.name=Test",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      },
    },
  ).trim();
}
function repo(dir: string) {
  git(dir, "init", "-q", "--initial-branch=main");
  write(dir, "a", "committed\n");
  write(dir, "deleted", "old");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "start");
}

test("前后台同轮撤回和恢复，逐库起点、放回、补仓库与重启", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "permission" }]] });
  const roots = ["前台", "后台", "库存"].map((name) => join(realpathSync.native(f.projectDir), name));
  for (const dir of roots) {
    mkdirSync(dir);
    repo(dir);
  }
  const [front, back, stock] = roots;
  assert.ok(front && back && stock);
  git(front, "branch", "v1");
  write(front, "a", "local");
  write(f.projectDir, "说明", "共同规则");
  await f.trust();
  const found = await f.send({ type: "project_repos", projectDir: f.projectDir, details: true });
  assert.ok(found.type === "project_repos" && found.repositories.length === 3);
  const copy = {
    repositories: { selected: [{ root: front, base: "v1" }, { root: back }], shared: true },
  };
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "c",
    agentId: "test",
    projectDir: f.projectDir,
    copy,
    text: "改会员价",
  });
  await t.waitFor(
    async () =>
      assert.ok(["failed", "awaiting_approval"].includes((await f.conversation()).task.state)),
    { timeout: 15000 },
  );
  const wait = await f.conversation();
  assert.equal(wait.task.state, "awaiting_approval", wait.task.reason);
  const approval = wait.entries.find((e) => e.kind === "approval");
  assert.ok(approval);
  for (const dir of ["前台", "后台"]) write(wait.task.workDir, `${dir}/a`, "会员价");
  await f.send({
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: approval.approval.requestId,
    optionId: "allow:1",
  });
  await f.wait("completed");
  const { task } = await f.conversation();
  assert.equal(task.state, "completed", task.reason);
  assert.equal(read(task.workDir, "说明"), "共同规则");
  assert.equal(read(task.workDir, "前台/a"), "会员价");
  assert.ok(!existsSync(join(task.workDir, "库存")));
  assert.equal(read(front, "a"), "local");
  const common = { taskId: "t", turnId: task.turnId };
  const undo = await f.send({ type: "undo", ...common, commandId: "u" });
  assert.ok(undo.type === "receipt" && undo.status === "done", JSON.stringify(undo));
  for (const name of ["前台", "后台"]) assert.equal(read(task.workDir, `${name}/a`), "committed\n");
  await f.send({ type: "redo", ...common, commandId: "redo" });
  const add = await f.send({
    type: "attach_repo",
    commandId: "add",
    taskId: "t",
    projectDir: stock,
  });
  assert.ok(add.type === "receipt" && add.status === "done", JSON.stringify(add));
  assert.equal(read(task.workDir, "库存/a"), "committed\n");
  await f.reopen();
  const preview = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(preview.type === "put_back_preview");
  assert.deepEqual(
    preview.files.map((x) => x.change.path),
    ["前台/a", "后台/a"],
  );
  assert.equal(preview.files[0]?.conflict, true);
  const put = await f.send({ type: "put_back", taskId: "t", commandId: "put" });
  assert.ok(put.type === "receipt" && put.status === "conflict");
  assert.equal(read(back, "a"), "committed\n");
  await f.send({ type: "put_back", taskId: "t", overwrite: ["前台/a"], commandId: "put2" });
  for (const dir of [front, back]) assert.equal(read(dir, "a"), "会员价");
  assert.equal((await f.engine.git.checkout(join(task.workDir, "后台")))?.owner, back);
  const remove = await f.send({ type: "remove_copy", taskId: "t", commandId: "r" });
  assert.ok(remove.type === "receipt" && remove.status === "done", JSON.stringify(remove));
  for (const dir of roots) assert.doesNotMatch(git(dir, "worktree", "list"), /olivercode/);
});

test("工作区文件和链接不能授予信任，外加库只放回自己的目录", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const other = join(realpathSync.native(f.root), "项目乙");
  mkdirSync(other);
  repo(other);
  write(f.projectDir, "示例.code-workspace", JSON.stringify({ folders: [{ path: "../项目乙" }] }));
  symlinkSync(other, join(f.projectDir, "别名"), "junction");
  await f.trust();
  const found = await f.send({ type: "project_repos", projectDir: f.projectDir, details: true });
  assert.ok(found.type === "project_repos");
  assert.deepEqual(found.repositories, []);
  assert.deepEqual(found.suggestions, [other]);
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "c",
    agentId: "test",
    projectDir: f.projectDir,
    copy: { repositories: { shared: false, selected: [{ root: other }] } },
    text: "开始",
  });
  const fail = await f.wait("failed");
  assert.equal(fail.task.reason, "untrusted_project");
  await f.trust(other);
  await f.send({
    type: "create",
    taskId: "other",
    commandId: "ok",
    agentId: "test",
    projectDir: f.projectDir,
    copy: { repositories: { shared: false, selected: [{ root: other }] } },
    text: "开始",
  });
  const { task } = await f.wait("completed", "other");
  assert.ok(!existsSync(join(task.workDir, "示例.code-workspace")));
  write(task.workDir, "项目乙/a", "B");
  const preview = await f.send({ type: "put_back_preview", taskId: "other" });
  assert.ok(preview.type === "put_back_preview" && !preview.files.length);
  const receipt = await f.send({
    type: "put_back",
    commandId: "external",
    taskId: "other",
    repository: "项目乙",
  });
  assert.ok(receipt.type === "receipt" && receipt.status === "done", JSON.stringify(receipt));
  assert.equal(read(other, "a"), "B");
  assert.ok(!existsSync(join(f.projectDir, "项目乙")));
  await f.send({ type: "undo_put_back", taskId: "other", commandId: "undo-external" });
  assert.equal(read(other, "a"), "committed\n");
});

test("附属仓库只带已选择的本机内容，保留父库固定版本，不执行项目提供的更新指令", async (t) => {
  const f = await fixture(t, { turns: [[], []] });
  const root = realpathSync.native(f.projectDir);
  repo(root);
  const sub = join(root, "部件");
  mkdirSync(sub);
  repo(sub);
  const commit = git(sub, "rev-parse", "HEAD");
  git(sub, "checkout", "--quiet", "--detach", commit);
  write(
    root,
    ".gitmodules",
    '[submodule "child"]\n\tpath = 部件\n\turl = https://example.invalid/foo\n',
  );
  git(root, "add", ".gitmodules");
  git(root, "update-index", "--add", "--cacheinfo", "160000", commit, "部件");
  git(root, "commit", "-qm", "link");
  write(sub, "a", "本地改动");
  await f.trust();
  for (const selected of [false, true]) {
    const id = selected ? "with" : "without";
    await f.send({
      type: "create",
      taskId: id,
      commandId: id,
      agentId: "test",
      projectDir: root,
      copy: { repositories: { shared: true, selected: selected ? [{ root: sub }] : [] } },
      text: "看下部件",
    });
    const { task } = await f.wait("completed", id);
    assert.equal(task.workspace.kind, "copy");
    assert.equal(git(task.workDir, "rev-parse", ":部件"), commit);
    if (selected) {
      assert.equal(read(task.workDir, "部件/a"), "本地改动");
      assert.equal(git(join(task.workDir, "部件"), "rev-parse", "HEAD"), commit);
      assert.match(read(task.workDir, "部件/.git"), /^gitdir: /);
    } else {
      assert.ok(!existsSync(join(task.workDir, "部件/a")));
      assert.ok(task.workspace.kind === "copy" && task.workspace.leftOut.includes("部件"));
    }
    const remove = await f.send({ type: "remove_copy", taskId: id, commandId: `rm-${id}` });
    assert.ok(remove.type === "receipt" && remove.status === "done", JSON.stringify(remove));
    assert.equal(read(sub, "a"), "本地改动");
    assert.doesNotMatch(git(sub, "worktree", "list"), /olivercode/);
  }
});

test("补库时退出，重启只清理登记的工作树，留下用户新文件，原任务能重新补库", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const root = realpathSync.native(f.projectDir);
  repo(root);
  await f.trust();
  await f.send({
    type: "create",
    projectDir: root,
    taskId: "t",
    commandId: "run",
    agentId: "test",
    copy: {},
    text: "开始",
  });
  const { task } = await f.wait("completed");
  const stock = join(root, "库存");
  mkdirSync(stock);
  repo(stock);
  for (const edited of [false, true]) {
    await f.engine.close();
    const db = sqlite(join(f.root, "data", "engine.sqlite"), () => {});
    try {
      const row = db.get("copies", pathKey(task.workDir));
      assert.ok(row);
      const m = await memberOf(root, stock, gitPath, () => true);
      await materializeMember(
        row,
        m,
        gitPath,
        1024 * 1024,
        new AbortController().signal,
        () => {
          db.transaction(() =>
            db.put("copies", pathKey(task.workDir), { ...row, attaching: m }, row.taskId),
          );
        },
        () => {},
      );
      if (edited) write(task.workDir, "库存/在编辑", "别删");
    } finally {
      db.close();
    }
    assert.match(git(stock, "worktree", "list"), /olivercode/);
    await f.reopen();
    const { workspace } = (await f.conversation()).task;
    assert.ok(workspace.kind === "copy" && workspace.state === "ready");
    assert.equal(existsSync(join(task.workDir, "库存")), false);
    assert.doesNotMatch(git(stock, "worktree", "list"), /olivercode/);
    const saved = workspace.recoveredRepositories?.find((p) => p.includes("unfinished-"));
    if (edited) {
      assert.ok(saved);
      assert.equal(read(saved, "在编辑"), "别删");
    } else assert.equal(saved, undefined);
  }
  const add = await f.send({
    type: "attach_repo",
    taskId: "t",
    commandId: "again",
    projectDir: stock,
  });
  assert.ok(add.type === "receipt" && add.status === "done", JSON.stringify(add));
  assert.equal(read(task.workDir, "库存/a"), "committed\n");
});

test("副本文件夹丢了能从备份找回，两个仓库的改动照样能放回", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const root = realpathSync.native(f.projectDir);
  const [front, back] = ["前台", "后台"].map((name) => join(root, name));
  assert.ok(front && back);
  for (const dir of [front, back]) {
    mkdirSync(dir);
    repo(dir);
  }
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "c",
    agentId: "test",
    projectDir: root,
    copy: {},
    text: "改会员价",
  });
  const { task } = await f.wait("completed");
  for (const name of ["前台", "后台"]) write(task.workDir, `${name}/a`, "会员价");
  const removed = await f.send({ type: "remove_copy", taskId: "t", force: true, commandId: "rm" });
  assert.ok(removed.type === "receipt" && removed.status === "done", JSON.stringify(removed));
  const preview = await f.send({ type: "restore_copy_preview", taskId: "t" });
  assert.ok(preview.type === "restore_copy_preview" && preview.action === "snapshot");
  const restored = await f.send({
    type: "restore_copy",
    taskId: "t",
    commandId: "restore",
    version: preview.version,
  });
  assert.ok(restored.type === "receipt" && restored.status === "done", JSON.stringify(restored));
  await f.reopen();
  const { task: now } = await f.conversation();
  assert.ok(now.workspace.kind === "copy" && now.workspace.state === "ready");
  assert.deepEqual(
    now.workspace.repositories?.map((r) => r.unavailable),
    [true, true],
  );
  write(now.workDir, "后台/a", "新价格");
  const put = await f.send({ type: "put_back", taskId: "t", commandId: "put" });
  assert.ok(put.type === "receipt" && put.status === "done", JSON.stringify(put));
  assert.equal(read(back, "a"), "新价格");
  const remove = await f.send({ type: "remove_copy", taskId: "t", commandId: "rm2" });
  assert.ok(remove.type === "receipt" && remove.status === "done", JSON.stringify(remove));
});

test("项目文件夹搬家后，副本里的两个仓库还连着各自的原仓库", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const root = realpathSync.native(f.projectDir);
  for (const name of ["前台", "后台"]) {
    mkdirSync(join(root, name));
    repo(join(root, name));
  }
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "c",
    agentId: "test",
    projectDir: root,
    copy: {},
    text: "改会员价",
  });
  const { task } = await f.wait("completed");
  write(task.workDir, "前台/a", "会员价");
  const moved = join(realpathSync.native(f.root), "搬走的商城");
  renameSync(root, moved);
  await f.trust(moved);
  const move = await f.send({
    type: "relocate",
    taskId: "t",
    commandId: "move",
    projectDir: moved,
    scope: "folder",
  });
  assert.ok(move.type === "receipt" && move.status === "done", JSON.stringify(move));
  const { task: now } = await f.conversation();
  assert.ok(now.workspace.kind === "copy" && now.workspace.state === "ready");
  assert.deepEqual(
    now.workspace.repositories?.map((r) => r.root),
    ["前台", "后台"].map((name) => join(moved, name)),
  );
  assert.match(git(join(now.workDir, "前台"), "status", "--short"), /M a/);
  const put = await f.send({ type: "put_back", taskId: "t", commandId: "put" });
  assert.ok(put.type === "receipt" && put.status === "done", JSON.stringify(put));
  assert.equal(read(moved, "前台/a"), "会员价");
  const remove = await f.send({ type: "remove_copy", taskId: "t", commandId: "rm" });
  assert.ok(remove.type === "receipt" && remove.status === "done", JSON.stringify(remove));
  assert.doesNotMatch(git(join(moved, "前台"), "worktree", "list"), /olivercode/);
});

test("没人挑过仓库时，带不了的那个只提示，不拦住任务", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const root = realpathSync.native(f.projectDir);
  for (const name of ["参考", "前台"]) {
    mkdirSync(join(root, name));
    repo(join(root, name));
  }
  git(join(root, "参考"), "sparse-checkout", "set", "--no-cone", "/a");
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "c",
    agentId: "test",
    projectDir: root,
    copy: {},
    text: "改会员价",
  });
  const { task } = await f.wait("completed");
  assert.ok(task.workspace.kind === "copy");
  assert.deepEqual(task.workspace.leftOut, ["参考"]);
  assert.equal(read(task.workDir, "前台/a"), "committed\n");
  assert.ok(!existsSync(join(task.workDir, "参考")));
  rmSync(join(root, "参考"), { recursive: true });
});
