import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { GitApi } from "@olivercode/contracts";
import { Snapshots } from "@olivercode/snapshots";
import { connection } from "../src/access.ts";
import { commit, commitPlan } from "../src/commit.ts";
import { createGit, type GitHost } from "../src/index.ts";
import { preparationCommand } from "../src/prepare.ts";
import { Git, run } from "../src/process.ts";
import { pullSource } from "../src/pull.ts";
import { network } from "../src/remote.ts";
import { repository } from "../src/repo.ts";

const win = process.platform === "win32";
const gitPath = execFileSync(win ? "where.exe" : "which", ["git"], { encoding: "utf8" })
  .trim()
  .split(/\r?\n/)[0] as string;
const author = { name: "测试", email: "test@example.invalid" };
const operation = () => ({ actionId: randomUUID() });
const version = ({ planId, version }: { planId: string; version: string }) => ({ planId, version });
async function fixture(t: TestContext) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "oc-本机 git-")));
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: parent,
    USERPROFILE: parent,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: win ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  const cmd = (cwd: string, ...args: string[]) =>
    execFileSync(gitPath, ["-c", "gc.auto=0", ...args], { cwd, env, encoding: "utf8" }).trimEnd();
  const workDir = join(parent, "示例");
  await mkdir(workDir);
  const git = (...args: string[]) => cmd(workDir, ...args);
  const write = (path: string, value: string) => writeFile(join(workDir, path), value);
  const at = { workDir };
  const trusted = new Set([workDir]);
  const locks: string[] = [];
  const host: GitHost = {
    gitPath,
    testRemoteRoot: parent,
    isTrusted: async (root) => trusted.has(root),
    copyOwner: async () => undefined,
    tasks: async () => [],
    exclusive: async (root, work) => {
      locks.push(root);
      return work();
    },
    async *snapshots() {},
    backup: async () => {},
  };
  const service = await createGit(host);
  t.after(async () => {
    await service.close();
    await rm(parent, { recursive: true, force: true, maxRetries: 3 });
  });
  const api = service.handlers;
  const seed = async () => {
    git("init", "-qb", "main");
    await write("说明.txt", "初稿\n");
    await write("已有", "1\n");
    await write("另外", "留着\n");
    git("add", ".");
    git("commit", "-qm", "第一版");
    return git("rev-parse", "HEAD");
  };
  return { parent, at, workDir, cmd, git, write, host, locks, api, service, seed, trusted, env };
}

test("未提交与任务快照分组，保留别的已选文件及后来改动", async (t) => {
  const { api, host, git, seed, at, workDir, write, parent } = await fixture(t);
  assert.equal((await api.status(at)).kind, "folder");
  const head = await seed();
  await write("已有", "之前\n");
  await write("另外", "挑好\n");
  git("add", "另外");
  await write("另外", "又改了\n");
  const store = await Snapshots.open({ root: workDir, dataDir: join(parent, "备份"), gitPath });
  const before = await store.view();
  await write("说明.txt", "终稿\n");
  const after = await store.view();
  host.snapshots = async function* () {
    yield { before, after, mixed: false };
  };
  await write("-x [0] 中文", "1\n");
  const plan = GitApi.methods.commitPlan.output.parse(
    await api.commitPlan({ ...at, taskId: "task" }),
  );
  assert.equal(plan.head, head);
  assert.equal(plan.author, undefined);
  assert.deepEqual(Object.fromEntries(plan.files.map((f) => [f.path, f.origin])), {
    "说明.txt": "task",
    另外: "unknown",
    已有: "previous",
    "-x [0] 中文": "unknown",
  });
  const pick = { path: "另外", version: "picked" } as const;
  const input = { ...at, ...version(plan) };
  assert.equal((await api.commitFile({ ...input, pick })).after, "挑好\n");
  assert.equal(
    (await api.commitFile({ ...input, pick: { ...pick, version: "whole" } })).after,
    "又改了\n",
  );
  const receipt = await api.commit({
    ...input,
    picks: [
      pick,
      { path: "说明.txt", version: "whole" },
      { path: "-x [0] 中文", version: "whole" },
    ],
    message: "--说明 <tag>",
    author,
  });
  assert.equal(receipt.indexState, "synced");
  assert.equal(git("show", "HEAD:另外"), "挑好");
  assert.equal(git("show", "HEAD:已有"), "1");
  assert.equal(git("show", "HEAD:-x [0] 中文"), "1");
  assert.equal(git("show", ":另外"), "挑好");
  assert.equal(git("log", "-1", "--format=%s"), "--说明 <tag>");
  assert.equal(await readFile(join(workDir, "另外"), "utf8"), "又改了\n");
  const view = await api.changes({ ...at, source: { kind: "working" } });
  assert.equal((await api.file({ ...at, viewId: view.viewId, path: "另外" })).after, "又改了\n");
  await assert.rejects(api.commit({ ...input, picks: [pick], message: "重复", author }), {
    code: "stale_plan",
  });
});

test("首次提交、部分删除、作者、旧计划和不可信配置", async (t) => {
  const { api, at, workDir, seed, git, write } = await fixture(t);
  await seed();
  await write("另外", "替换\n");
  git("add", "另外");
  await rm(join(workDir, "已有"));
  const make = async () => ({
    ...at,
    ...version(await api.commitPlan(at)),
    picks: [{ version: "whole" as const, path: "已有" }],
    message: "删除",
  });
  await assert.rejects(api.commit(await make()), { code: "author_required" });
  const stale = await make();
  await write("说明.txt", "不同");
  await assert.rejects(api.commit({ ...stale, author }), { code: "stale_plan" });
  await api.commit({ ...(await make()), author });
  assert.equal(git("show", ":另外"), "替换");
  assert.equal(git("show", "HEAD:另外"), "留着");
  assert.equal(git("ls-files", "已有"), "");
  await write(".git/hooks/pre-commit", "exit 0");
  if (win) {
    const guarded = await api.commitPlan(at);
    assert.equal(guarded.hooks?.[0]?.name, "pre-commit");
    await assert.rejects(
      api.commit({
        ...at,
        ...version(guarded),
        author,
        picks: [{ path: "另外", version: "picked" }],
        message: "未同意",
      }),
      { code: "hooks_required" },
    );
  } else await assert.rejects(api.commitPlan(at), { code: "hooks_required" });
  git("config", "filter.bad.clean", "echo no");
  await assert.rejects(api.status(at), { code: "unsafe_config" });
});

test("创建、分支计划、共同起点、首次提交的差异和分页", async (t) => {
  const { api, at, workDir, git, parent, write, trusted } = await fixture(t);
  const created = await api.create({ parent, ...operation(), git: true, name: "本机" });
  assert.equal(created.git, true);
  await assert.rejects(api.create({ parent, ...operation(), git: false, name: "本机" }), {
    code: "folder_exists",
  });
  await assert.rejects(api.create({ parent, ...operation(), git: false, name: "COM1.txt" }), {
    code: "invalid_name",
  });
  await assert.rejects(api.status({ workDir: created.projectDir }), { code: "untrusted_project" });
  trusted.add(created.projectDir);
  assert.equal((await api.status({ workDir: created.projectDir })).kind, "git");
  git("init", "-qb", "main");
  await write("文件", "1\n");
  const { committedOid: initial } = await api.commit({
    ...at,
    ...version(await api.commitPlan(at)),
    author,
    message: "初稿",
    picks: [{ path: "文件", version: "whole" }],
  });
  const rootView = await api.changes({ ...at, source: { kind: "commit", oid: initial } });
  assert.equal(rootView.changes[0]?.kind, "added");
  await assert.rejects(
    api.branchPlan({ ...at, move: { kind: "create", name: "--help", switchTo: true } }),
    { code: "invalid_branch" },
  );
  const branch = await api.branchPlan({
    ...at,
    move: { kind: "create", name: "dev", switchTo: true },
  });
  await api.applyBranch({ ...at, ...version(branch) });
  assert.equal(git("branch", "--show-current"), "dev");
  await write("文件", "2\n");
  git("commit", "-qam", "第二版");
  git("switch", "-q", "main");
  await write("主线", "新");
  git("add", ".");
  git("commit", "-qm", "主线更新");
  await api.applyBranch({
    ...at,
    ...version(await api.branchPlan({ ...at, move: { kind: "switch", name: "dev" } })),
  });
  await write("新文件", "3\n");
  for (const includeWorking of [true, false]) {
    const view = await api.changes({ ...at, source: { kind: "main", includeWorking } });
    assert.equal(view.left, initial);
    assert.equal(view.changes.length, includeWorking ? 2 : 1);
    const file = await api.file({ ...at, viewId: view.viewId, path: "文件" });
    assert.equal(file.before, "1\n");
    assert.equal(file.after, "2\n");
  }
  const plan = await api.branchPlan({ ...at, move: { kind: "switch", name: "main" } });
  await assert.rejects(api.applyBranch({ ...at, ...version(plan) }), { code: "dirty" });
  assert.equal((await api.commits({ ...at, limit: 1 })).more, true);
  assert.equal((await api.commits({ ...at, limit: 1, offset: 1 })).commits[0]?.oid, initial);
  await mkdir(join(workDir, "src"));
  trusted.add(join(workDir, "src"));
  trusted.delete(workDir);
  assert.equal((await api.status({ workDir: join(workDir, "src") })).kind, "needs_root");
});

test("临时本地远端，普通上传后核实、下载、刷新和快进", async (t) => {
  const { api, at, service, cmd, git, write, seed, parent, trusted } = await fixture(t);
  const head = await seed();
  const url = join(parent, "remote.git");
  cmd(parent, "init", "-q", "--bare", "-b", "main", url);
  git("remote", "add", "origin", url);
  const plan = await api.pushPlan({ ...at, ...operation(), ...version(await api.pushTarget(at)) });
  assert.equal(plan.head, head);
  assert.equal(plan.commits[0]?.identity, "unknown");
  const op = operation();
  const off = service.subscribe((e) => {
    if (e.type === "progress" && e.phase === "checking" && e.actionId === op.actionId)
      void api.cancel(op);
  });
  const pushed = await api.push({ ...at, ...op, ...version(plan) });
  assert.equal(pushed.outcome, "verified");
  off();
  assert.equal(cmd(url, "rev-parse", "HEAD"), head);
  const copy = await api.clone({ url, name: "下载", parent, ...operation() });
  trusted.add(copy.projectDir);
  const other = { workDir: copy.projectDir };
  const status = await api.status(other);
  assert.ok(status.kind === "git" && status.upstream === "origin/main");
  await write("说明.txt", "上传更新");
  git("commit", "-qam", "更新");
  const plan2 = await api.pushPlan({ ...at, ...operation(), ...version(await api.pushTarget(at)) });
  assert.equal(plan2.commits.length, 1);
  assert.equal((await api.push({ ...at, ...operation(), ...version(plan2) })).outcome, "verified");
  const next = await api.refresh({
    ...other,
    ...operation(),
    ...version(await api.refreshPlan(other)),
  });
  assert.ok(next.kind === "git" && next.behind === 1);
  await api.applyBranch({
    ...other,
    ...version(await api.branchPlan({ ...other, move: { kind: "forward" } })),
  });
  assert.equal(cmd(copy.projectDir, "rev-parse", "HEAD"), git("rev-parse", "HEAD"));
  await assert.rejects(
    api.pushPlan({ ...at, ...operation(), ...version(await api.pushTarget(at)) }),
    { code: "up_to_date" },
  );
});
test("取消和失败只清理私有目录，拒绝夹带令牌的网址", async (t) => {
  const { api, service, parent, seed, workDir } = await fixture(t);
  await seed();
  const op = operation();
  const args = { parent, name: "下载", ...op };
  await assert.rejects(api.clone({ ...args, url: "https://name:FAKE-TOKEN@example.invalid/a/b" }), {
    code: "invalid_url",
    message: "invalid_url",
  });
  service.subscribe((e) => {
    if (e.type === "progress" && e.phase === "connecting" && e.actionId === op.actionId)
      void api.cancel(op);
  });
  await assert.rejects(api.clone({ ...args, url: workDir }), { code: "cancelled" });
  assert.deepEqual(await readdir(parent), ["示例"]);
});

test("准备命令只运行看过的版本一次", async (t) => {
  const { api, at, workDir, write } = await fixture(t);
  const suggest = async () => {
    const plan = (await api.preparations({ ...at, copy: false })).candidates[0];
    assert.ok(plan);
    return { ...at, ...operation(), ...version(plan) };
  };
  await write("package.json", JSON.stringify({ scripts: { setup: "echo ok > ready" } }));
  const stale = await suggest();
  await write("package.json", JSON.stringify({ scripts: { setup: "echo yes > ready" } }));
  await assert.rejects(api.prepare(stale), { code: "stale_plan" });
  assert.deepEqual(await readdir(workDir), ["package.json"]);
  const args = await suggest();
  assert.equal((await api.prepare(args)).exitCode, 0);
  await assert.rejects(api.prepare(args), { code: "stale_plan" });
  assert.ok((await readdir(workDir)).includes("ready"));
});

test("文件、原有选择或分支变化时旧计划失效，同名锁和其他内容原样留下", async (t) => {
  const { api, git, at, seed, write, workDir } = await fixture(t);
  const head = await seed();
  await write("说明.txt", "第二版\n");
  const make = async () => ({
    ...at,
    ...version(await api.commitPlan(at)),
    picks: [{ path: "说明.txt", version: "whole" as const }],
    message: "保存",
    author,
  });
  const first = await make();
  await write("已有", "别人的\n");
  git("add", "已有");
  await assert.rejects(api.commit(first), { code: "stale_plan" });
  const second = await make();
  git("switch", "-q", "-c", "other");
  await assert.rejects(api.commit(second), { code: "stale_plan" });
  const third = await make();
  await write(".git/index.lock", "别人的锁");
  await assert.rejects(api.commit(third), { code: "git_busy" });
  assert.equal(await readFile(join(workDir, ".git/index.lock"), "utf8"), "别人的锁");
  await rm(join(workDir, ".git/index.lock"));
  await write(".git/MERGE_HEAD", `${head}\n`);
  await assert.rejects(api.commitPlan(at), { code: "git_busy" });
  assert.equal(git("show", ":已有"), "别人的");
  assert.equal(git("rev-parse", "HEAD"), head);
});
test("挑好删除后重新建同名文件、二进制和换行转换", async (t) => {
  const { api, git, at, seed, workDir, write } = await fixture(t);
  await seed();
  git("rm", "-q", "已有");
  await write("已有", "重新建的\r\n");
  await write(".gitattributes", "*.txt text eol=lf\n");
  await write("说明.txt", "新的一行\r\n");
  await writeFile(join(workDir, "bin"), Buffer.of(0, 1, 255));
  const plan = await api.commitPlan(at);
  const file = plan.files.find((f) => f.path === "已有");
  assert.ok(file?.picked && file.working);
  const args = { ...at, ...version(plan) };
  assert.equal(
    (await api.commitFile({ ...args, pick: { path: "已有", version: "picked" } })).change.kind,
    "deleted",
  );
  assert.equal(
    (await api.commitFile({ ...args, pick: { path: "bin", version: "whole" } })).change.binary,
    true,
  );
  assert.equal(
    (await api.commitFile({ ...args, pick: { path: "说明.txt", version: "whole" } })).after,
    "新的一行\n",
  );
  await api.commit({
    ...args,
    author,
    picks: [
      { path: "已有", version: "picked" },
      { path: "说明.txt", version: "whole" },
    ],
    message: "保留后来的改动",
  });
  assert.equal(git("ls-files", "已有"), "");
  assert.equal(await readFile(join(workDir, "已有"), "utf8"), "重新建的\r\n");
  assert.equal(await readFile(join(workDir, "说明.txt"), "utf8"), "新的一行\r\n");
});
test("忽略的换行规则变化也不能使提交与预览不同", async (t) => {
  const { api, at, seed, write, git } = await fixture(t);
  const head = await seed();
  await write(".git/info/exclude", ".gitattributes\n");
  await write(".gitattributes", "*.txt text eol=lf\n");
  await write("说明.txt", "新内容\r\n");
  const plan = await api.commitPlan(at);
  const pick = { path: "说明.txt", version: "whole" as const };
  const args = { ...at, ...version(plan) };
  assert.equal((await api.commitFile({ ...args, pick })).after, "新内容\n");
  await write(".gitattributes", "*.txt -text\n");
  await assert.rejects(api.commit({ ...args, picks: [pick], message: "更新", author }), {
    code: "stale_plan",
  });
  assert.equal(git("rev-parse", "HEAD"), head);
  const next = await api.commitPlan(at);
  await write(".git/info/attributes", "*.txt text eol=lf\n");
  await assert.rejects(api.commitFile({ ...at, ...version(next), pick }), { code: "stale_plan" });
});
test("分支确认后即使工作区仍显示干净，外部改过索引也要重看", async (t) => {
  const { api, git, at, seed } = await fixture(t);
  await seed();
  git("branch", "next");
  const plan = await api.branchPlan({ ...at, move: { kind: "switch", name: "next" } });
  git("update-index", "--assume-unchanged", "已有");
  git("update-index", "--no-assume-unchanged", "已有");
  assert.equal(git("status", "--porcelain"), "");
  await assert.rejects(api.applyBranch({ ...at, ...version(plan) }), { code: "stale_plan" });
  assert.equal(git("branch", "--show-current"), "main");
});
test("分支变动、忽略文件和其他任务不能被切换悄悄覆盖", async (t) => {
  const { api, git, at, seed, workDir, write } = await fixture(t);
  await seed();
  await write(".gitignore", "keep\n");
  git("add", ".gitignore");
  git("commit", "-qm", "保留本机设置");
  git("switch", "-qc", "target");
  await write("keep", "来自目标分支");
  git("add", "-f", "keep");
  git("commit", "-qm", "目标");
  git("switch", "-q", "main");
  await write("keep", "用户的未跟踪文件");
  const move = { kind: "switch" as const, name: "target" };
  const plan = await api.branchPlan({ ...at, move });
  await assert.rejects(api.applyBranch({ ...at, ...version(plan) }), { code: "check_branch" });
  assert.equal(await readFile(join(workDir, "keep"), "utf8"), "用户的未跟踪文件");
  assert.equal(git("branch", "--show-current"), "main");
  const changed = await api.branchPlan({ ...at, move });
  git("update-ref", "refs/heads/target", git("rev-parse", "HEAD"), changed.target);
  await assert.rejects(api.applyBranch({ ...at, ...version(changed) }), { code: "stale_plan" });
});
test("另一个上传目标、别人提交、安装钩子和远端前移", async (t) => {
  const { api, git, cmd, parent, seed, at, write, workDir } = await fixture(t);
  const head = await seed();
  const first = join(parent, "原站.git"),
    second = join(parent, "上传.git");
  for (const dir of [first, second]) cmd(parent, "init", "-q", "--bare", "-b", "main", dir);
  git("remote", "add", "origin", first);
  git("remote", "add", "publish", second);
  git("config", "branch.main.remote", "origin");
  git("config", "branch.main.merge", "refs/heads/main");
  git("config", "branch.main.pushRemote", "publish");
  git("config", "user.name", "Another");
  git("config", "user.email", "other@example.invalid");
  await write("未保存", "不能上传");
  const plan = async () =>
    api.pushPlan({ ...at, ...operation(), ...version(await api.pushTarget(at)) });
  const reviewed = await plan();
  assert.equal(reviewed.remote, "publish");
  assert.equal(reviewed.commits[0]?.identity, "other");
  await write(".git/hooks/pre-push", "exit 0");
  await assert.rejects(api.push({ ...at, ...operation(), ...version(reviewed) }), {
    code: "hooks_required",
  });
  await rm(join(workDir, ".git/hooks/pre-push"));
  const old = await plan();
  const other = await api.clone({ parent, name: "另一个人", url: workDir, ...operation() });
  await writeFile(join(other.projectDir, "外部文件"), "新版本");
  cmd(other.projectDir, "add", ".");
  cmd(other.projectDir, "commit", "-qm", "别人先传了");
  cmd(other.projectDir, "push", "-q", "--", second, "HEAD:refs/heads/main");
  const theirs = cmd(second, "rev-parse", "HEAD");
  await assert.rejects(api.push({ ...at, ...operation(), ...version(old) }), {
    code: "stale_plan",
  });
  await assert.rejects(plan(), { code: "diverged" });
  assert.equal(cmd(second, "rev-parse", "HEAD"), theirs);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(cmd(first, "for-each-ref"), "");
});
test("下载中同名目录出现，绝不删除；失败和取消不留下半个项目", async (t) => {
  const { api, service, workDir, parent, seed } = await fixture(t);
  await seed();
  const dest = join(parent, "结果");
  const op = operation();
  const off = service.subscribe((event) => {
    if (event.type === "progress" && event.phase === "checking" && event.actionId === op.actionId) {
      if (!existsSync(dest)) {
        mkdirSync(dest);
        writeFileSync(join(dest, "自己的"), "保留");
      }
    }
  });
  await assert.rejects(api.clone({ ...op, parent, name: "结果", url: workDir }), {
    code: "folder_exists",
  });
  off();
  assert.equal(await readFile(join(dest, "自己的"), "utf8"), "保留");
  await assert.rejects(api.clone({ ...operation(), parent, name: "错误", url: dest }), {
    code: "remote_failed",
  });
  assert.deepEqual((await readdir(parent)).sort(), ["示例", "结果"].sort());
});
test("脚本内容变化、非法来源和准备命令取消", async (t) => {
  const { api, service, write, workDir, at } = await fixture(t);
  await write("t3.json", JSON.stringify({ runOnWorktreeCreate: "node ./setup.js" }));
  await write("setup.js", "//v1");
  const old = (await api.preparations({ ...at, copy: false })).candidates[0];
  assert.ok(old);
  await write("setup.js", "//v2");
  await assert.rejects(api.prepare({ ...at, ...operation(), ...version(old) }), {
    code: "stale_plan",
  });
  await write("t3.json", JSON.stringify({ runOnWorktreeCreate: "TOKEN=not-a-key echo wrong" }));
  assert.deepEqual((await api.preparations({ ...at, copy: false })).candidates, []);
  await write("t3.json", JSON.stringify({ runOnWorktreeCreate: "echo bad > should-not-run" }));
  const fresh = (await api.preparations({ ...at, copy: false })).candidates[0];
  assert.ok(fresh);
  const op = operation();
  service.subscribe((e) => {
    if (e.type === "progress" && e.phase === "preparing") void api.cancel(op);
  });
  await assert.rejects(api.prepare({ ...at, ...op, ...version(fresh) }), { code: "cancelled" });
  assert.equal(existsSync(join(workDir, "should-not-run")), false);
});

test("提交后原索引被占用，回执带提交号，绝不删除别人新建的锁", async (t) => {
  const { workDir, parent, seed, host, at, write, git } = await fixture(t);
  await seed();
  await write("说明.txt", "只提交一次");
  const home = await mkdtemp(join(parent, "temp-"));
  const lock = join(workDir, ".git", "index.lock");
  class SimulatedContention extends Git {
    override async run(cwd: string, args: string[], opts?: Parameters<Git["run"]>[2]) {
      const result = await super.run(cwd, args, opts);
      if (args[0] === "update-ref") {
        await rename(lock, join(parent, "owned"));
        await writeFile(lock, "foreign");
      }
      return result;
    }
  }
  const r = await repository(host, new SimulatedContention(gitPath, home), workDir);
  const plan = await commitPlan(host, r, at);
  const result = await commit(
    host,
    r,
    plan,
    {
      ...at,
      ...version(plan.info),
      author,
      message: "文件被占用",
      picks: [{ path: "说明.txt", version: "whole" }],
    },
    async () => {},
  );
  assert.equal(result.committedOid, git("rev-parse", "HEAD"));
  assert.equal(result.indexState, "check");
  assert.deepEqual(result.checkPaths, ["说明.txt"]);
  assert.equal(await readFile(lock, "utf8"), "foreign");
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
});
test("万级文件只取列表上限，按需读一份，监视器和配置命令不执行", async (t) => {
  const { at, seed, api, git, workDir, env } = await fixture(t);
  await seed();
  const b = git("rev-parse", "HEAD:说明.txt");
  const rows = Array.from({ length: 10002 }, (_, i) => `100644 blob ${b}\tfile-${i}\n`).join("");
  const tree = execFileSync(gitPath, ["mktree"], {
    env,
    cwd: workDir,
    input: rows,
    encoding: "utf8",
  }).trim();
  const oid = git("commit-tree", tree, "-m", "大批文件");
  const view = await api.changes({ ...at, source: { kind: "commit", oid } });
  assert.equal(view.truncated, true);
  assert.equal(view.changes.length, 10000);
  const data = await api.file({ ...at, viewId: view.viewId, path: "file-0" });
  assert.equal(data.after, "初稿\n");
  git("config", "core.fsmonitor", "echo bad > unexpected");
  await assert.rejects(api.status(at), { code: "unsafe_config" });
  assert.equal(existsSync(join(workDir, "unexpected")), false);
});
test("缺少 Git 和进程超时使用稳定错误，不回传子进程文字", async (t) => {
  const { workDir, env } = await fixture(t);
  await assert.rejects(run(join(workDir, "missing-git"), [], { cwd: workDir, env }), {
    code: "git_missing",
  });
  await assert.rejects(
    run(process.execPath, ["-e", "process.stderr.write('sensitive');setInterval(()=>{},10000)"], {
      cwd: workDir,
      env,
      timeout: 150,
    }),
    { code: "timeout", message: "timeout" },
  );
});

test("白名单按系统、全局、仓库优先级取值，随附 Git 可单独工作", async (t) => {
  const { parent, host, api, at, git, seed, write, cmd } = await fixture(t);
  await seed();
  const systemConfig = join(parent, "system");
  host.machine = { home: parent, systemConfig };
  await writeFile(
    systemConfig,
    "[core]\n autocrlf = true\n[user]\n name = System\n email = system@example.invalid\n[init]\n defaultBranch = first\n",
  );
  await writeFile(
    join(parent, ".gitconfig"),
    '[user]\n name = Global\n[core]\n excludesFile = ~/ignore\n[alias]\n danger = !echo bad\n[filter "danger"]\n clean = false\n[credential]\n helper = !false\n',
  );
  await writeFile(join(parent, "ignore"), "omit\n");
  await write("omit", "skip");
  const created = await api.create({ parent, name: "initial", git: true, ...operation() });
  assert.equal(cmd(created.projectDir, "branch", "--show-current"), "first");
  await write("说明.txt", "改动\r\n");
  const plan = await api.commitPlan(at);
  assert.deepEqual(plan.author, { name: "Global", email: "system@example.invalid" });
  assert.deepEqual(
    plan.files.map((x) => x.path),
    ["说明.txt"],
  );
  const pick = { path: "说明.txt", version: "whole" as const };
  assert.equal((await api.commitFile({ ...at, ...version(plan), pick })).after, "改动\n");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Local");
  const local = await api.commitPlan(at);
  assert.equal(local.author?.name, "Local");
  assert.equal((await api.commitFile({ ...at, ...version(local), pick })).after, "改动\r\n");
});
test("三种 autocrlf、显式属性和无设置兜底都按实际提交内容预览", async (t) => {
  const { parent, host, api, at, git, seed, write, workDir } = await fixture(t);
  await seed();
  host.machine = { home: parent, systemConfig: join(parent, "system") };
  await writeFile(join(parent, "system"), "");
  const path = "说明.txt";
  const next = "一\r\n改动\r\n三\r\n";
  await write(path, "一\n二\n三\n");
  git("commit", "-qam", "旧内容");
  await write(path, next);
  for (const [crlf, attr, expected] of [
    ["true", "", "lf"],
    ["input", "", "lf"],
    ["false", "", "crlf"],
    ["false", "text", "lf"],
    ["true", "-text", "crlf"],
    ["false", "text eol=crlf", "lf"],
    ["", "text eol=lf", "lf"],
    ["", "", "lf"],
  ] as const) {
    await writeFile(join(parent, ".gitconfig"), crlf ? `[core]\n autocrlf = ${crlf}\n` : "");
    await write(".gitattributes", attr ? `*.txt ${attr}\n` : "");
    const p = await api.commitPlan(at);
    const pick = { path, version: "whole" as const };
    const args = { ...at, ...version(p) };
    const f = p.files.find((f) => f.path === path);
    assert.equal(f?.keepEndings, !crlf && !attr ? "LF" : undefined, crlf + attr);
    const preview = await api.commitFile({ ...args, pick });
    assert.equal(preview.after, expected === "lf" ? next.replaceAll("\r", "") : next, crlf + attr);
    if (!crlf && !attr) {
      assert.equal(
        (await api.commitFile({ ...args, pick: { ...pick, useDiskEndings: true } })).after,
        next,
      );
      await api.commit({ ...args, picks: [pick], author, message: "只改一行" });
      assert.match(git("diff", "--numstat", "HEAD^", "HEAD"), /^1\t1\t/);
      assert.equal(await readFile(join(workDir, path), "utf8"), next);
    }
  }
  await write(path, "一\r\n二\n三\n");
  assert.equal(
    (await api.commitPlan(at)).files.find((f) => f.path === path)?.keepEndings,
    undefined,
  );
  await write(path, "一\r\n二\r\n三\r\n");
  git("commit", "-qam", "换成 CRLF");
  await write(path, "一\n修改\n三\n");
  const p = await api.commitPlan(at);
  assert.equal(p.files.find((f) => f.path === path)?.keepEndings, "CRLF");
  assert.equal(
    (await api.commitFile({ ...at, ...version(p), pick: { path, version: "whole" } })).after,
    "一\r\n修改\r\n三\r\n",
  );
});

test("系统 autocrlf 和无设置时整份暂存都只提交改过的一行，磁盘保留 CRLF", async (t) => {
  const { parent, host, api, at, env, git, seed, write, workDir } = await fixture(t);
  await seed();
  const systemConfig = join(parent, "system");
  host.machine = { home: parent, systemConfig };
  const path = "说明.txt";
  await write(path, "第一行\n第二行\n第三行\n");
  git("commit", "-qam", "起点");
  for (const staged of [false, true]) {
    await writeFile(systemConfig, staged ? "" : "[core]\n autocrlf = true\n");
    const line = staged ? "暂存的内容" : "修改的内容";
    const disk = `第一行\r\n${line}\r\n第三行\r\n`;
    await write(path, disk);
    if (staged) git("add", "--", path);
    const plan = await api.commitPlan(at);
    const file = plan.files.find((f) => f.path === path);
    assert.equal(file?.picked, staged);
    assert.equal(file?.working, !staged);
    assert.equal(file?.keepEndings, staged ? "LF" : undefined);
    const args = { ...at, ...version(plan) };
    const pick = { path, version: "whole" as const };
    const expected = disk.replaceAll("\r", "");
    assert.equal((await api.commitFile({ ...args, pick })).after, expected);
    if (staged) {
      const changed = await api.commitFile({ ...args, pick: { ...pick, useDiskEndings: true } });
      assert.equal(changed.after, disk);
    }
    await api.commit({ ...args, picks: [pick], author, message: line });
    assert.match(git("diff", "--numstat", "HEAD^", "HEAD", "--", path), /^1\t1\t/);
    for (const ref of [`HEAD:${path}`, `:${path}`]) {
      const bytes = execFileSync(gitPath, ["cat-file", "blob", ref], { cwd: workDir, env });
      assert.deepEqual(bytes, Buffer.from(expected));
    }
    assert.equal(await readFile(join(workDir, path), "utf8"), disk);
  }
});

test("暂存版混用换行时，整份仍与上次提交比较，已挑好的部分保持原样", async (t) => {
  const { api, at, git, seed, write } = await fixture(t);
  await seed();
  const path = "说明.txt";
  const staged = "取消\r\n保存\n";
  await write(path, staged);
  git("add", "--", path);
  await write(path, "取消\r\n继续\r\n");
  const plan = await api.commitPlan(at);
  const entry = plan.files.find((f) => f.path === path);
  assert.ok(entry?.picked && entry.working);
  assert.equal(entry.keepEndings, "LF");
  const preview = (choice: "whole" | "picked") =>
    api.commitFile({ ...at, ...version(plan), pick: { path, version: choice } });
  assert.equal((await preview("picked")).after, staged);
  assert.equal((await preview("whole")).after, "取消\n继续\n");
});

test("没有 Git 作者时由应用记住，重开带出，项目设置优先", async (t) => {
  const { api, host, git, seed, at, write } = await fixture(t);
  await seed();
  await write("已有", "第二版");
  let saved: typeof author | undefined;
  host.saveAuthor = async (a) => {
    saved = a;
  };
  host.author = () => saved;
  const plan = await api.commitPlan(at);
  assert.equal(plan.author, undefined);
  await api.commit({
    ...at,
    ...version(plan),
    picks: [{ path: "已有", version: "whole" }],
    message: "新版本",
    author,
  });
  assert.deepEqual(saved, author);
  const next = await createGit(host);
  t.after(() => next.close());
  const after = await next.handlers.commitPlan(at);
  assert.deepEqual(after.author, author);
  assert.equal(after.savedAuthor, true);
  assert.doesNotMatch(git("config", "--local", "--list"), /user\.(name|email)/);
  git("config", "user.name", "Project");
  git("config", "user.email", "local@example.invalid");
  assert.equal((await next.handlers.commitPlan(at)).author?.name, "Project");
});

test("项目脚本展示内容，记住、收回和跳过都按脚本版本生效", async (t) => {
  const { api, git, seed, at, workDir, write } = await fixture(t);
  await seed();
  const dir = join(workDir, ".husky", "_");
  await mkdir(dir, { recursive: true });
  git("config", "core.hooksPath", ".husky/_");
  await write(".husky/pre-commit", "echo reviewed\n");
  await write(".husky/_/h", "echo setup\n");
  await write(".husky/_/pre-commit", "#!/bin/sh\necho ok >> .git/ran\n");
  await chmod(join(dir, "pre-commit"), 0o755);
  const submit = async (hookChoice?: "run" | "remember" | "skip") => {
    const p = await api.commitPlan(at);
    return api.commit({
      ...at,
      ...version(p),
      author,
      message: "测试",
      picks: [{ path: "已有", version: "whole" }],
      hookChoice,
    });
  };
  await write("已有", "2");
  const p = await api.commitPlan(at);
  assert.equal(p.hooks?.[0]?.dependencies.length, 2);
  assert.match(p.hooks?.[0]?.content ?? "", /echo ok/);
  await assert.rejects(submit(), { code: "hooks_required" });
  assert.equal(existsSync(join(workDir, ".git", "ran")), false);
  await submit("remember");
  assert.equal((await api.commitPlan(at)).hooks?.[0]?.approved, true);
  await write("已有", "3");
  await submit();
  const grants = await api.permissions({});
  assert.equal(grants.permissions.length, 1);
  await api.revoke({ id: grants.permissions[0]?.id ?? "" });
  await write("已有", "4");
  await assert.rejects(submit(), { code: "hooks_required" });
  await submit("remember");
  await write(".husky/pre-commit", "echo changed\n");
  await write("已有", "5");
  await assert.rejects(submit(), { code: "hooks_required" });
  assert.equal((await submit("skip")).hookResult, "skipped");
  assert.equal((await readFile(join(workDir, ".git", "ran"), "utf8")).trim().split("\n").length, 3);
});
test("脚本拒绝、改动文件、取消与缺少签名工具不会产生额外提交", async (t) => {
  const { api, git, seed, at, workDir, write, service } = await fixture(t);
  const head = await seed();
  await write("已有", "2");
  const path = ".git/hooks/pre-commit";
  const script = async (text: string) => {
    await write(path, `#!/bin/sh\n${text}\n`);
    await chmod(join(workDir, path), 0o755);
  };
  const op = operation();
  const submit = async (sign = false) =>
    api.commit({
      ...op,
      ...at,
      ...version(await api.commitPlan(at)),
      author,
      message: "提交",
      picks: [{ path: "已有", version: "whole" }],
      hookChoice: "run",
      sign,
    });
  await script("exit 1");
  await assert.rejects(submit(), { code: "hook_rejected" });
  await script("echo changed > changed");
  await assert.rejects(submit(), { code: "hook_changed" });
  assert.equal(existsSync(join(workDir, "changed")), true);
  await script("echo bad > no");
  const off = service.subscribe((e) => {
    if (e.type === "progress" && e.phase === "hooks") void api.cancel(op);
  });
  await assert.rejects(submit(), { code: "cancelled" });
  off();
  assert.equal(existsSync(join(workDir, "no")), false);
  await rm(join(workDir, path));
  git("config", "commit.gpgSign", "true");
  assert.equal((await api.commitPlan(at)).signing, true);
  await assert.rejects(submit(), { code: "signing_required" });
  await assert.rejects(submit(true), { code: "signing_required" });
  assert.equal(git("rev-parse", "HEAD"), head);
});
test("运行上传前脚本时只传计划里的分支，项目拒绝后没有上传", async (t) => {
  const { api, git, seed, at, workDir, write, parent, cmd } = await fixture(t);
  await seed();
  const target = join(parent, "upload.git");
  cmd(parent, "init", "-q", "--bare", target);
  git("remote", "add", "origin", target);
  await write(".git/hooks/pre-push", "#!/bin/sh\ncat > .git/line\nexit 1\n");
  await chmod(join(workDir, ".git", "hooks", "pre-push"), 0o755);
  const plan = await api.pushPlan({ ...at, ...operation(), ...version(await api.pushTarget(at)) });
  assert.equal(plan.hooks?.[0]?.name, "pre-push");
  await assert.rejects(api.push({ ...at, ...operation(), ...version(plan), hookChoice: "run" }), {
    code: "hook_rejected",
  });
  assert.match(await readFile(join(workDir, ".git", "line"), "utf8"), /^refs\/heads\/main /);
  assert.equal(cmd(target, "for-each-ref"), "");
  await write("dirty", "before\n");
  await write(".git/hooks/pre-push", "#!/bin/sh\necho after > dirty\n");
  const changed = await api.pushPlan({
    ...at,
    ...operation(),
    ...version(await api.pushTarget(at)),
  });
  await assert.rejects(
    api.push({ ...at, ...operation(), ...version(changed), hookChoice: "run" }),
    {
      code: "hook_changed",
    },
  );
  assert.equal((await readFile(join(workDir, "dirty"), "utf8")).trim(), "after");
  assert.equal(cmd(target, "for-each-ref"), "");
});

test("只让 Git 按主机使用假助手，不执行配置命令，禁止携带登录跳转", async (t) => {
  const { host, parent, api } = await fixture(t);
  const helper = join(parent, "helper"),
    log = join(parent, "calls");
  const sys = join(parent, "system");
  await writeFile(sys, "");
  host.machine = {
    home: parent,
    systemConfig: sys,
    installedGit: gitPath,
    helpers: { manager: helper, gh: helper, osxkeychain: helper },
  };
  await writeFile(
    helper,
    `#!/bin/sh\necho "$1" >> '${log.replaceAll("\\", "/")}'\necho quit=true\n`,
    { mode: 0o755 },
  );
  const url = "https://example.invalid/team/x";
  const config = join(parent, ".gitconfig");
  await writeFile(
    config,
    '[credential "https://example.invalid"]\n helper=manager\n[credential "https://other.invalid"]\n helper=!echo not-allowed\n',
  );
  const offer = await api.connection({ ...operation(), url });
  assert.equal(offer.helper, "Git Credential Manager");
  assert.equal(
    (await api.connection({ ...operation(), url: "https://other.invalid/team/x" })).helper,
    undefined,
  );
  assert.equal(existsSync(log), false);
  const git = new Git(gitPath, await mkdtemp(join(parent, "empty-")));
  const transfer = { signal: new AbortController().signal, progress: () => {} };
  const grant = (await connection(host, git, url, transfer, parent)).grant("once");
  const opts = network({ url, protocol: "https" }, { ...transfer, access: grant });
  const input = "protocol=https\nhost=example.invalid\n\n";
  await git.run(git.home, ["credential", "fill"], { ...opts, input, accept: [128] });
  assert.equal((await readFile(log, "utf8")).trim(), "get");
  await git.run(git.home, ["credential", "fill"], {
    ...opts,
    input: input.replace("example", "other"),
    accept: [128],
  });
  assert.equal((await readFile(log, "utf8")).trim(), "get");
  assert.equal(
    await git.text(git.home, ["config", "--get", "http.followRedirects"], opts),
    "false",
  );
  for (const [name, label] of [
    ["!gh auth git-credential", "GitHub CLI"],
    ["osxkeychain", "macOS 钥匙串"],
  ]) {
    await writeFile(config, `[credential]\n helper=${name}\n`);
    assert.equal((await api.connection({ ...operation(), url })).helper, label);
  }
});
test("假 SSH 只连接本机临时仓库，明确确认指纹后才登录，换指纹和收回会重问", async (t) => {
  const { host, parent, api, seed, workDir } = await fixture(t);
  await seed();
  const ssh = join(parent, "ssh"),
    scan = join(parent, "keyscan.cjs"),
    log = join(parent, "called");
  const sys = join(parent, "system");
  await writeFile(sys, "");
  host.machine = {
    home: parent,
    systemConfig: sys,
    installedGit: gitPath,
    ssh,
    keyscan: [process.execPath, scan],
  };
  const fakeKey = (key: string) =>
    writeFile(scan, `console.log('code.invalid ssh-ed25519 ${key}')`);
  await fakeKey("ZmFrZQ==");
  await writeFile(
    ssh,
    `#!/bin/sh\nprintf '%s ' "$@" > '${log.replaceAll("\\", "/")}'\nexec '${gitPath.replaceAll("\\", "/")}' upload-pack '${workDir.replaceAll("\\", "/")}'\n`,
    { mode: 0o755 },
  );
  const url = "git@code.invalid:team/test.git";
  const args = { url, parent, name: "checkout", ...operation() };
  const ask = () => api.connection({ url, ...operation() });
  const first = await ask();
  assert.equal(first.approved, false);
  assert.match(first.fingerprints[0] ?? "", /SHA256:/);
  assert.equal(existsSync(log), false);
  await assert.rejects(api.clone(args), { code: "ssh_fingerprint" });
  assert.equal(existsSync(log), false);
  const dest = await api.clone({ ...args, access: { ...version(first), choice: "remember" } });
  assert.equal(await readFile(join(dest.projectDir, "说明.txt"), "utf8"), "初稿\n");
  const line = await readFile(log, "utf8");
  assert.match(line, /BatchMode=yes/);
  assert.match(line, /StrictHostKeyChecking=yes/);
  assert.equal((await ask()).approved, true);
  assert.equal(
    (await api.connection({ url: "ssh://git@else.invalid/team/test.git", ...operation() }))
      .approved,
    false,
  );
  await fakeKey("bmV3");
  assert.equal((await ask()).approved, false);
  await fakeKey("ZmFrZQ==");
  const saved = await ask();
  const permission = (await api.permissions({})).permissions[0];
  assert.ok(permission);
  await api.revoke({ id: permission.id });
  await assert.rejects(
    api.clone({ ...args, name: "next", access: { ...version(saved), choice: "saved" } }),
    { code: "stale_plan" },
  );
  assert.equal((await ask()).approved, false);
});

test("未加载的过滤器和缺少 LFS 时不能把原始内容提交进仓库", async (t) => {
  const { seed, api, at, git, write } = await fixture(t);
  const head = await seed();
  await write(".gitattributes", "*.bin filter=lfs -text\n*.foo filter=custom\n");
  await write("a.bin", "raw");
  await write("b.foo", "ordinary");
  for (const [path, filter, code] of [
    ["a.bin", "lfs", "lfs_required"],
    ["b.foo", "custom", "filter_required"],
  ] as const) {
    const plan = await api.commitPlan(at);
    assert.equal(plan.files.find((f) => f.path === path)?.filter, filter);
    await assert.rejects(
      api.commit({
        ...at,
        ...version(plan),
        picks: [{ path, version: "whole" }],
        author,
        message: "不允许",
      }),
      { code },
    );
  }
  git("add", "a.bin");
  const p = await api.commitPlan(at);
  await assert.rejects(
    api.commit({
      ...at,
      ...version(p),
      picks: [{ path: "a.bin", version: "picked" }],
      author,
      message: "挑好的原文",
    }),
    { code: "lfs_failed" },
  );
  assert.equal(git("rev-parse", "HEAD"), head);
});
test("用隔离的假 git-lfs 对超过 16 MiB 的文件核对指针，错误输出不能提交", async (t) => {
  const { seed, api, at, git, write, host, parent, workDir } = await fixture(t);
  const head = await seed();
  const script = join(parent, "lfs.cjs"),
    system = join(parent, "system");
  await writeFile(system, "");
  host.machine = { home: parent, systemConfig: system, lfs: [process.execPath, script] };
  await write(".gitattributes", "*.bin filter=lfs -text\n");
  await writeFile(join(workDir, "big.bin"), Buffer.alloc(17 * 1024 * 1024, 37));
  git("config", "filter.lfs.clean", "echo unexpected > bad");
  const make = async () => ({
    ...at,
    ...version(await api.commitPlan(at)),
    picks: [{ path: "big.bin", version: "whole" as const }],
    author,
    message: "大文件",
  });
  const preview = await api.commitFile({
    ...(await make()),
    pick: { path: "big.bin", version: "whole" },
  });
  assert.match(preview.after ?? "", /oid sha256:[a-f0-9]{64}\nsize 17825792\n/);
  assert.equal(existsSync(join(workDir, "bad")), false);
  await assert.rejects(api.commit(await make()), { code: "lfs_required" });
  await writeFile(script, "console.log('raw bytes')");
  await assert.rejects(api.commit({ ...(await make()), useLfs: true }), { code: "lfs_failed" });
  assert.equal(git("rev-parse", "HEAD"), head);
  await writeFile(
    script,
    "const b=require('node:fs').readFileSync(0);const h=require('node:crypto').createHash('sha256').update(b).digest('hex');console.log('version https://git-lfs.github.com/spec/v1\\noid sha256:'+h+'\\nsize '+b.length);",
  );
  await api.commit({ ...(await make()), useLfs: true });
  assert.equal(git("show", "HEAD:big.bin"), preview.after?.trim());
  const hash = preview.after?.split("sha256:")[1]?.split("\n")[0] ?? "";
  assert.equal(
    (
      await readFile(
        join(workDir, ".git", "lfs", "objects", hash.slice(0, 2), hash.slice(2, 4), hash),
      )
    ).length,
    17 * 1024 * 1024,
  );
  assert.equal(existsSync(join(workDir, "bad")), false);
});

test("外部工作目录、子模块、稀疏检出、引用配置和地址改写都能安全查看", async (t) => {
  const { host, api, seed, workDir, at, write, git, parent, trusted, cmd } = await fixture(t);
  const initial = await seed();
  const original = join(workDir, ".git", "index");
  const review = async (dir: string, reason: string) => {
    const where = { workDir: dir };
    const index = await readFile(original);
    const s = await api.status(where);
    assert.ok(s.kind === "git" && s.readOnly === reason, JSON.stringify(s));
    assert.equal(s.head, initial);
    assert.ok((await api.branches(where)).branches.some((b) => b.name === "main"));
    const log = await api.commits(where);
    assert.equal(log.commits[0]?.oid, initial);
    const main = await api.changes({ ...where, source: { kind: "main", includeWorking: true } });
    assert.equal(main.left, initial);
    const view = await api.changes({ ...where, source: { kind: "commit", oid: initial } });
    assert.equal((await api.file({ ...where, viewId: view.viewId, path: "已有" })).after, "1\n");
    await assert.rejects(api.commitPlan(where), { code: reason });
    await assert.rejects(
      api.branchPlan({ ...where, move: { kind: "create", name: "next", switchTo: true } }),
      { code: reason },
    );
    assert.deepEqual(await readFile(original), index);
  };
  const external = join(parent, "user-owned");
  git("worktree", "add", "-qb", "secondary", external, "HEAD");
  trusted.add(external);
  await review(external, "external_worktree");
  assert.equal(cmd(external, "branch", "--show-current"), "secondary");
  await write(
    ".gitmodules",
    '[submodule "another"]\n path = child\n url = https://example.invalid/fake/code\n',
  );
  await review(workDir, "submodules");
  await rm(join(workDir, ".gitmodules"));
  git("config", "url.https://example.invalid/.insteadOf", "no:");
  await review(workDir, "rewrites");
  git("config", "--unset", "url.https://example.invalid/.insteadOf");
  await write(
    "external.cfg",
    '[filter "bad"]\n clean = echo bad > did-run\n[core]\n fsmonitor = echo bad > did-run\n',
  );
  await write(".gitattributes", "* filter=bad\n");
  git("config", "include.path", "../external.cfg");
  await review(workDir, "included_config");
  assert.equal(existsSync(join(workDir, "did-run")), false);
  git("config", "--unset", "include.path");
  await rm(join(workDir, ".gitattributes"));
  await rm(join(workDir, "external.cfg"));
  git("sparse-checkout", "set", "--cone", "src");
  await review(workDir, "sparse");
  const pointer = join(parent, "unrelated");
  await mkdir(pointer);
  trusted.add(pointer);
  await writeFile(
    join(pointer, ".git"),
    `gitdir: ${join(workDir, ".git", "worktrees", "user-owned")}`,
  );
  await assert.rejects(api.status({ workDir: pointer }), { code: "unsupported_checkout" });
  assert.equal(await host.copyOwner(at.workDir), undefined);
});

test("只比较父库记录的子模块版本，不进入子目录", async (t) => {
  const { seed, api, at, git, write } = await fixture(t);
  const initial = await seed();
  await write(
    ".gitmodules",
    '[submodule "child"]\n path = child\n url = https://example.invalid/demo/ref\n',
  );
  git("add", ".gitmodules");
  git("update-index", "--add", "--cacheinfo", "160000", initial, "child");
  git("commit", "-qm", "父库记录");
  const view = await api.changes({
    ...at,
    source: { kind: "commit", oid: git("rev-parse", "HEAD") },
  });
  const detail = await api.file({ ...at, viewId: view.viewId, path: "child" });
  assert.equal(detail.after, `Subproject commit ${initial}\n`);
});

test("上传已到达但核对时掉线，重开后先查远端，不自动重传或泄露内容", async (t) => {
  const { seed, host, parent, at, git, write, cmd } = await fixture(t);
  await seed();
  const dir = join(parent, "receipts");
  await mkdir(dir);
  host.dataDir = dir;
  const url = join(parent, "offline.git"),
    offline = `${url}.off`;
  cmd(parent, "init", "-q", "--bare", "-b", "main", url);
  git("remote", "add", "origin", url);
  const first = await createGit(host);
  const api = first.handlers;
  await write("已有", "private-change");
  const commitPlan = await api.commitPlan(at);
  const receipt = await api.commit({
    ...at,
    ...version(commitPlan),
    author,
    message: "sensitive-message",
    picks: [{ path: "已有", version: "whole" }],
  });
  const review = await api.pushPlan({
    ...at,
    ...operation(),
    ...version(await api.pushTarget(at)),
  });
  const op = operation();
  first.subscribe((event) => {
    if (
      event.type === "progress" &&
      event.actionId === op.actionId &&
      event.phase === "checking" &&
      existsSync(url)
    )
      renameSync(url, offline);
  });
  assert.equal((await api.push({ ...at, ...op, ...version(review) })).outcome, "unknown");
  await first.close();
  await rename(offline, url);
  const head = cmd(url, "rev-parse", "HEAD");
  assert.equal(head, receipt.committedOid);
  const second = await createGit(host);
  const reopened = second.handlers;
  const before = await reopened.status(at);
  assert.ok(before.kind === "git");
  assert.equal(before.lastCommit?.outcome, "saved");
  assert.equal(before.lastCommit?.head, head);
  assert.equal(before.lastUpload?.outcome, "unknown");
  const alternate = join(parent, "another.git");
  cmd(parent, "init", "-q", "--bare", "-b", "main", alternate);
  git("remote", "set-url", "origin", alternate);
  const switched = await reopened.status(at);
  assert.ok(switched.kind === "git");
  assert.equal(switched.lastUpload, undefined);
  assert.equal((await reopened.pushTarget(at)).unconfirmed, undefined);
  git("remote", "set-url", "origin", url);
  const pending = await reopened.pushTarget(at);
  assert.equal(pending.unconfirmed?.head, head);
  await assert.rejects(reopened.pushPlan({ ...at, ...operation(), ...version(pending) }), {
    code: "check_upload",
  });
  const check = await reopened.pushTarget(at);
  assert.equal(
    (await reopened.checkUpload({ ...at, ...operation(), ...version(check) })).outcome,
    "verified",
  );
  assert.equal(cmd(url, "rev-parse", "HEAD"), head);
  await second.close();
  const third = await createGit(host);
  const after = await third.handlers.status(at);
  assert.ok(after.kind === "git");
  assert.equal(after.lastUpload?.outcome, "verified");
  assert.equal((await third.handlers.pushTarget(at)).unconfirmed, undefined);
  // Windows cannot remove the folder while a database in it is open.
  await third.close();
  const bytes = await readFile(join(dir, "git.sqlite"));
  for (const field of [
    "sensitive-message",
    "private-change",
    "test@example.invalid",
    "offline.git",
  ])
    assert.equal(bytes.includes(field), false);
});

test("要求签名时先核对签名头，再记录提交成功，不使用真实密钥", async (t) => {
  const { api, git, host, seed, at, parent, write } = await fixture(t);
  const head = await seed();
  const systemConfig = join(parent, "system");
  const gpg = join(parent, "fixture-gpg");
  await writeFile(systemConfig, "");
  host.machine = { home: parent, systemConfig, installedGit: gitPath, gpg };
  git("config", "commit.gpgSign", "true");
  await write("已有", "2");
  const submit = async () =>
    api.commit({
      ...at,
      ...version(await api.commitPlan(at)),
      author,
      sign: true,
      message: "有签名的版本",
      picks: [{ path: "已有", version: "whole" }],
    });
  const fake = async (output: string) =>
    writeFile(
      gpg,
      `#!/bin/sh
cat > /dev/null
printf '\\n[GNUPG:] SIG_CREATED D 1 10 00 0 0000000000000000\\n' >&2
printf '%s\\n' '${output}'\n`,
      { mode: 0o755 },
    );
  await fake("unsigned");
  await assert.rejects(submit(), { code: "signing_required" });
  assert.equal(git("rev-parse", "HEAD"), head);
  await fake("-----BEGIN PGP SIGNATURE-----\n\nZmFrZQ==\n-----END PGP SIGNATURE-----");
  const saved = await submit();
  assert.match(
    git("cat-file", "commit", saved.committedOid),
    /^gpgsig -----BEGIN PGP SIGNATURE-----$/m,
  );
  const state = await api.status(at);
  assert.ok(state.kind === "git");
  assert.equal(state.lastCommit?.outcome, "saved");
});

test("Windows 按来源选择解释器，让 cmd 原样接收 npm 的引号、中文与 &&", () => {
  const command = '"工具 目录\\检查.cmd" "第一 步 & 第二步" && node "检查 文件.js"';
  const system = "C:\\Windows";
  for (const name of ["setup", "prepare"]) {
    const cmd = preparationCommand(`package.json · ${name}`, command, "win32", system);
    assert.equal(cmd.exe, "C:\\Windows\\System32\\cmd.exe");
    assert.equal(cmd.shell, "cmd.exe");
    assert.equal(cmd.windowsVerbatimArguments, true);
    assert.deepEqual(cmd.args, ["/d", "/s", "/c", `"${command}"`]);
  }
  const ps = preparationCommand("t3.json", 'Write-Output "中文 引号"', "win32", system);
  assert.equal(ps.shell, "PowerShell");
  assert.equal(ps.exe, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.ok(ps.args.at(-1)?.includes('Write-Output "中文 引号"'));
  assert.equal(ps.windowsVerbatimArguments, undefined);
  const posix = preparationCommand("package.json · setup", command, "darwin");
  assert.equal(posix.shell, "/bin/sh");
  assert.deepEqual(posix.args, ["-c", command]);
});

test("准备命令优先找项目的工具，支持带空格的中文脚本和参数，变化后需再次确认", async (t) => {
  const { api, at, workDir, write } = await fixture(t);
  const bin = join(workDir, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, win ? "oc-local-check.cmd" : "oc-local-check"),
    win ? "@echo off\r\nnode local.cjs %*\r\n" : '#!/bin/sh\nexec node local.cjs "$@"\n',
    { mode: 0o755 },
  );
  await write("local.cjs", 'require("node:fs").writeFileSync("first", process.argv[2])');
  const file = "准备 文件.cjs";
  await write(file, 'require("node:fs").writeFileSync("second", process.argv[2])');
  const command = 'oc-local-check "第一 步 & 开始" && node "./准备 文件.cjs" "第二 步"';
  await write("package.json", JSON.stringify({ scripts: { setup: command, prepare: command } }));
  await write("t3.json", JSON.stringify({ runOnWorktreeCreate: 'oc-local-check "第三 步"' }));
  const { candidates } = await api.preparations({ ...at, copy: false });
  assert.deepEqual(
    candidates.map((p) => p.shell),
    win ? ["PowerShell", "cmd.exe", "cmd.exe"] : ["/bin/sh", "/bin/sh", "/bin/sh"],
  );
  const [t3, setup, prepare] = candidates;
  assert.ok(t3 && setup && prepare);
  assert.equal(setup.command, command);
  const launch = (plan: typeof setup) => api.prepare({ ...at, ...operation(), ...version(plan) });
  assert.equal(existsSync(join(workDir, "first")), false);
  assert.equal((await launch(setup)).exitCode, 0);
  assert.equal(await readFile(join(workDir, "first"), "utf8"), "第一 步 & 开始");
  assert.equal(await readFile(join(workDir, "second"), "utf8"), "第二 步");
  assert.equal((await launch(t3)).exitCode, 0);
  assert.equal(await readFile(join(workDir, "first"), "utf8"), "第三 步");
  await write(file, "throw new Error()");
  await assert.rejects(launch(prepare), { code: "stale_plan" });
  assert.equal(await readFile(join(workDir, "first"), "utf8"), "第三 步");
});

test("私有合并请求只在同意后通过假 gh 取指定编号，核对来源且不留临时分支", async (t) => {
  const { parent, workDir, host, cmd, git, seed } = await fixture(t);
  const before = await seed();
  const remote = join(parent, "remote");
  cmd(parent, "clone", "-q", workDir, remote);
  cmd(remote, "commit", "--allow-empty", "-qm", "source");
  const head = cmd(remote, "rev-parse", "HEAD");
  cmd(remote, "update-ref", "refs/pull/42/head", head);
  const helper = join(parent, "fake gh"),
    log = join(parent, "calls");
  await writeFile(
    helper,
    `#!/bin/sh\necho "$*" >> '${log.replaceAll("\\", "/")}'\necho quit=true\n`,
    { mode: 0o755 },
  );
  const systemConfig = join(parent, "empty");
  await writeFile(systemConfig, "");
  host.machine = { home: parent, systemConfig };
  const transport = new Git(gitPath, await mkdtemp(join(parent, "home-")));
  const original = transport.run.bind(transport);
  const url = "https://example.invalid/team/demo.git";
  transport.run = async (cwd, args, opts) => {
    if (args[0] !== "fetch") return original(cwd, args, opts);
    assert.equal(args.at(-2), url);
    assert.equal(args.at(-1), "refs/pull/42/head:refs/heads/source");
    assert.equal(opts?.env?.GIT_ALLOW_PROTOCOL, "https");
    await original(cwd, ["credential", "fill"], {
      ...opts,
      input: "protocol=https\nhost=example.invalid\n\n",
      accept: [128],
    });
    assert.equal((await readFile(log, "utf8")).trim(), "auth git-credential get");
    return original(
      cwd,
      args.map((v) => (v === url ? remote : v)),
      { ...opts, env: { ...opts?.env, GIT_ALLOW_PROTOCOL: "file" } },
    );
  };
  const prepare = pullSource(host, transport, parent);
  const signal = new AbortController().signal;
  const source = { projectDir: workDir, url, number: 42, head, private: true, githubCli: helper };
  const denied = await prepare(source, signal);
  assert.equal(denied.info?.helper, "GitHub CLI");
  await assert.rejects(denied.bring(undefined, signal), { code: "confirmation_required" });
  assert.equal(existsSync(log), false);
  const allowed = await prepare(source, signal);
  assert.ok(allowed.info);
  await allowed.bring({ ...version(allowed.info), choice: "once" }, signal);
  assert.equal(git("cat-file", "-t", head), "commit");
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(git("branch", "--list"), "* main");
  await assert.rejects(allowed.bring(undefined, signal), { code: "stale_plan" });
  assert.equal((await prepare(source, signal)).info, undefined);
});

async function tracked(t: TestContext) {
  const f = await fixture(t);
  const { parent, workDir, seed, cmd, git } = f;
  const before = await seed();
  const origin = join(parent, "online");
  cmd(parent, "clone", "-q", workDir, origin);
  git("remote", "add", "origin", origin);
  git("fetch", "-q", "origin");
  git("remote", "set-head", "origin", "main");
  git("branch", "--set-upstream-to=origin/main", "main");
  await writeFile(join(origin, "说明.txt"), "网上修改\n");
  cmd(origin, "commit", "-qam", "online");
  return { ...f, before, origin, tip: cmd(origin, "rev-parse", "HEAD") };
}
test("从网上开始单独一份只取所选分支，已删除时不用本机缓存", async (t) => {
  const { origin, at, api, cmd, git, write, tip, before } = await tracked(t);
  await write("未存", "保留");
  const plan = await api.startPlan(at);
  assert.equal(plan.branch, "main");
  const result = await api.fetchStart({ ...at, ...operation(), ...version(plan) });
  assert.deepEqual(result, { base: "origin/main", baseCommit: tip });
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(git("rev-parse", "origin/main"), before);
  assert.match(git("status", "--porcelain"), /\?\?/);
  await assert.rejects(api.fetchStart({ ...at, ...operation(), ...version(plan) }), {
    code: "stale_plan",
  });
  cmd(origin, "branch", "topic");
  const deleted = await api.startPlan({ ...at, remoteRef: "refs/remotes/origin/topic" });
  cmd(origin, "branch", "-D", "topic");
  await assert.rejects(api.fetchStart({ ...at, ...operation(), ...version(deleted) }), {
    code: "remote_deleted",
  });
});
for (const mode of ["clean", "dirty", "busy", "changed", "diverged", "duringBackup"]) {
  test(`自动更新只快进已确认的空闲主分支 · ${mode}`, async (t) => {
    const { at, api, host, git, write, tip, before, workDir } = await tracked(t);
    const request = { ...at, background: true };
    assert.equal((await api.autoUpdate(request)).result, "off");
    const { autoKey } = await api.refreshPlan(at);
    assert.ok(autoKey);
    host.preferences = () => ({ autoKey, interval: 1, backgroundInterval: 10 });
    let backups = 0;
    host.backup = async () => {
      backups++;
      if (mode === "duringBackup") await write("说明.txt", "刚刚手改");
    };
    if (mode === "busy")
      host.exclusive = async () => {
        throw new Error("project_busy");
      };
    if (mode === "dirty") await write("新建笔记", "不要动");
    if (mode === "changed") git("switch", "-qc", "topic");
    if (mode === "diverged") git("commit", "--allow-empty", "-qm", "local");
    const head = git("rev-parse", "HEAD");
    const { result } = await api.autoUpdate(request);
    const expected: Record<string, string> = {
      clean: "updated",
      dirty: "dirty",
      busy: "project_busy",
      changed: "auto_changed",
      diverged: "diverged",
      duringBackup: "dirty",
    };
    assert.equal(result, expected[mode]);
    assert.equal(git("rev-parse", "HEAD"), mode === "clean" ? tip : head);
    if (mode === "dirty" || mode === "busy") assert.equal(git("rev-parse", "origin/main"), before);
    assert.equal(backups, Number(mode === "clean" || mode === "duringBackup"));
    if (mode === "duringBackup")
      assert.equal(await readFile(join(workDir, "说明.txt"), "utf8"), "刚刚手改");
    assert.equal((await api.autoUpdate(request)).result, "waiting");
  });
}
test("删除前列出未合入数，复查占用和目标版本", async (t) => {
  const { at, api, git, seed } = await fixture(t);
  const before = await seed();
  git("switch", "-qc", "topic");
  git("commit", "-qm", "pending", "--allow-empty");
  git("switch", "-q", "main");
  const preview = () => api.branchPlan({ ...at, move: { kind: "delete", name: "topic" } });
  const plan = await preview();
  assert.equal(plan.unmerged, 1);
  await assert.rejects(api.applyBranch({ ...at, ...version(plan) }), { code: "unmerged" });
  const stale = await preview();
  git("branch", "-f", "topic", before);
  await assert.rejects(api.applyBranch({ ...at, ...version(stale), confirmUnmerged: true }), {
    code: "stale_plan",
  });
  const final = await preview();
  assert.equal(final.unmerged, 0);
  await api.applyBranch({ ...at, ...version(final) });
  assert.equal(git("branch", "--list"), "* main");
});

test("模板和近期标题读取目标版本，忽略手改内容", async (t) => {
  const { api, at, git, seed, write, workDir } = await fixture(t);
  await seed();
  await mkdir(join(workDir, ".github"));
  const path = ".github/PULL_REQUEST_TEMPLATE.md";
  await write(path, "## 内容\n## 验证");
  git("add", path);
  git("commit", "-qm", "feat: 模板");
  await write(path, "未提交");
  const { template, titles, tip } = await api.writingContext({
    ...at,
    base: "refs/heads/main",
    history: true,
  });
  assert.equal(template, "## 内容\n## 验证");
  assert.equal(tip, git("rev-parse", "HEAD"));
  assert.deepEqual(titles, ["feat: 模板", "第一版"]);
  await assert.rejects(api.writingContext({ ...at, base: "HEAD:private" }), {
    code: "invalid_branch",
  });
});
test("只取已核对的附属仓库版本，跳过已有文件并拒绝过期计划", async (t) => {
  const { api, at, git, seed, parent, cmd, workDir, write } = await fixture(t);
  const commit = await seed();
  const url = join(parent, "module.git");
  cmd(parent, "clone", "-q", "--bare", workDir, url);
  await write(
    ".gitmodules",
    `[submodule "lib"]\n path = lib\n url = ${url.replaceAll("\\", "/")}\n`,
  );
  git("add", ".gitmodules");
  git("update-index", "--add", "--cacheinfo", "160000", commit, "lib");
  git("commit", "-qm", "添加依赖");
  await mkdir(join(workDir, "lib"));
  const first = (await api.submodules(at)).modules[0];
  assert.ok(first && !first.exists);
  assert.equal(first.commit, commit);
  await write("lib/用户.txt", "保留");
  await assert.rejects(api.downloadModule({ ...at, ...version(first), ...operation() }), {
    code: "stale_plan",
  });
  assert.equal((await api.submodules(at)).modules[0]?.exists, true);
  assert.equal(await readFile(join(workDir, "lib/用户.txt"), "utf8"), "保留");
  await rm(join(workDir, "lib/用户.txt"));
  const next = (await api.submodules(at)).modules[0];
  assert.ok(next);
  await api.downloadModule({ ...at, ...version(next), ...operation() });
  assert.equal(cmd(join(workDir, "lib"), "rev-parse", "HEAD"), commit);
  assert.equal(git("status", "--porcelain"), "");
});
test("下载按网站和所有者分层，分支名不能退回默认或标签", async (t) => {
  const { api, git, cmd, seed, parent, workDir } = await fixture(t);
  await seed();
  git("branch", "feature/导航");
  git("tag", "v1");
  const { downloadFolders } = await import("@olivercode/contracts");
  assert.deepEqual(downloadFolders("git@Example.com:team/group/p.git"), [
    "example.com",
    "team",
    "group",
  ]);
  assert.deepEqual(downloadFolders("https://example.com:8443/组/p.git"), [
    "example.com-8443",
    "组",
  ]);
  const copy = await api.clone({
    parent,
    name: "副本",
    url: workDir,
    branch: "feature/导航",
    ...operation(),
  });
  assert.equal(cmd(copy.projectDir, "branch", "--show-current"), "feature/导航");
  await assert.rejects(
    api.clone({ parent, name: "标签", url: workDir, branch: "v1", ...operation() }),
    { code: "invalid_branch" },
  );
  assert.equal(existsSync(join(parent, "标签")), false);
});

for (const mode of ["ok", "conflict", "changed"]) {
  test(`隔离变基按原基点从底层重放并整组核对 · ${mode}`, async (t) => {
    const { git, write, seed, service, parent, cmd, workDir } = await fixture(t);
    await seed();
    git("config", "user.name", "测试");
    git("config", "user.email", "test@example.invalid");
    git("checkout", "-qb", "one");
    await write("one", "1");
    git("add", ".");
    git("commit", "-qm", "one");
    const one = git("rev-parse", "HEAD");
    git("checkout", "-qb", "two");
    await write("two", "2");
    git("add", ".");
    git("commit", "-qm", "two");
    const two = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    await write(mode === "conflict" ? "two" : "new", "main");
    git("add", ".");
    git("commit", "-qm", "main");
    const base = git("rev-parse", "HEAD");
    const url = join(parent, "stack.git");
    cmd(parent, "clone", "-q", "--bare", workDir, url);
    const remote = (...args: string[]) => cmd(url, ...args);
    const { signal } = new AbortController();
    const plan = await service.prepareReplay(
      {
        projectDir: workDir,
        url,
        base,
        baseBranch: "main",
        layers: [
          { number: 1, branch: "one", head: one },
          { number: 2, branch: "two", head: two },
        ],
      },
      signal,
    );
    await write("已有", "不改");
    const run = () =>
      plan.apply(undefined, signal, async () => {
        if (mode === "changed") remote("update-ref", "refs/heads/two", one);
      });
    if (mode === "ok") {
      assert.deepEqual(await run(), [
        { number: 1, outcome: "done" },
        { number: 2, outcome: "done" },
      ]);
      assert.equal(remote("rev-parse", "one^"), base);
      assert.equal(remote("rev-parse", "two^"), remote("rev-parse", "one"));
      assert.equal(remote("rev-list", "--count", "main..two"), "2");
    } else {
      await assert.rejects(run(), { code: mode === "conflict" ? "replay_conflict" : "stale_plan" });
      assert.equal(remote("rev-parse", "one"), one);
      assert.equal(remote("rev-parse", "two"), mode === "changed" ? one : two);
    }
    assert.equal(git("rev-parse", "HEAD"), base);
    assert.equal(git("rev-parse", "two"), two);
    assert.equal(await readFile(join(workDir, "已有"), "utf8"), "不改");
  });
}

test("链接匹配列出同一项目的多个来源，略过含登录信息的网址", async (t) => {
  const { git, api, seed, at } = await fixture(t);
  await seed();
  git("remote", "add", "origin", "https://example.invalid/team/project.git");
  git("remote", "add", "other", "https://fake:pw@example.invalid/team/hidden.git");
  git("remote", "add", "upstream", "git@example.invalid:company/repo.git");
  assert.deepEqual((await api.remotes(at)).remotes, [
    { name: "origin", url: "https://example.invalid/team/project.git" },
    { name: "upstream", url: "git@example.invalid:company/repo.git" },
  ]);
});

test("启用前刚刚刷新过时，前后台都等满检查间隔", async (t) => {
  const { at, api, host } = await tracked(t);
  const plan = await api.refreshPlan(at);
  await api.refresh({ ...at, ...operation(), ...version(plan) });
  host.preferences = () => ({ autoKey: plan.autoKey, interval: 1, backgroundInterval: 15 });
  for (const background of [true, false]) {
    assert.equal((await api.autoUpdate({ ...at, background })).result, "waiting");
  }
});

test("布局脚本分开预览，只有已管理的副本能提议移除，修改后作废", async (t) => {
  const { api, at, write, host, workDir } = await fixture(t);
  const layout = { create: "node layout.cjs create", remove: "node layout.cjs remove" };
  await write("t3.json", JSON.stringify({ worktreeLayout: layout }));
  await write("layout.cjs", 'require("node:fs").writeFileSync("ran", process.argv[2])');
  const [create] = (await api.preparations({ ...at, copy: true })).candidates;
  assert.equal(create?.command, layout.create);
  assert.deepEqual((await api.preparations({ ...at, copy: false })).candidates, []);
  host.copyOwner = async () => workDir;
  const [remove] = (await api.preparations({ ...at, copy: false })).candidates;
  assert.ok(remove && remove.command === layout.remove);
  assert.equal(existsSync(join(workDir, "ran")), false);
  await write("layout.cjs", "throw Error()");
  await assert.rejects(api.prepare({ ...at, ...operation(), ...version(remove) }), {
    code: "stale_plan",
  });
  assert.equal(existsSync(join(workDir, "ran")), false);
});

test("下载按真实路径和历史深度筛选，附属仓库固定在记录的版本", async (t) => {
  const { api, git, seed, cmd, workDir, parent, write } = await fixture(t);
  const commit = await seed();
  const module = join(parent, "固定.git");
  cmd(parent, "clone", "--bare", "-q", workDir, module);
  await mkdir(join(workDir, "前台"));
  await write("前台/价格.txt", "会员");
  await write(
    ".gitmodules",
    `[submodule "lib"]\n path = lib\n url = ${module.replaceAll("\\", "/")}\n`,
  );
  git("add", ".");
  git("update-index", "--add", "--cacheinfo", "160000", commit, "lib");
  git("commit", "-qm", "第二版");
  const result = await api.clone({
    parent,
    name: "部分",
    url: workDir,
    sparse: ["前台", "lib"],
    depth: 1,
    modules: "recursive",
    moduleDepth: 1,
    ...operation(),
  });
  assert.equal(result.skipped, undefined);
  assert.equal(await readFile(join(result.projectDir, "前台/价格.txt"), "utf8"), "会员");
  assert.equal(existsSync(join(result.projectDir, "另外")), false);
  assert.equal(cmd(result.projectDir, "rev-list", "--count", "HEAD"), "1");
  assert.equal(cmd(join(result.projectDir, "lib"), "rev-parse", "HEAD"), commit);
  for (const path of ["../逃逸", "不存在", "*"])
    await assert.rejects(
      api.clone({ parent, name: "拒绝", url: workDir, sparse: [path], ...operation() }),
      { code: "invalid_sparse" },
    );
  assert.equal(existsSync(join(parent, "拒绝")), false);
});
