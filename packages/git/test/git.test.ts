import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import {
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
import { commit, commitPlan } from "../src/commit.ts";
import { createGit, type GitHost } from "../src/index.ts";
import { Git, run } from "../src/process.ts";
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
  await assert.rejects(api.commitPlan(at), { code: "hooks_required" });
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
