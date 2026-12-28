import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  ForgeApi,
  type ForgeRepo,
  forgeLayers,
  siteGitUrl,
  type Task,
} from "@olivercode/contracts";
import { createGit } from "@olivercode/git";
import type { Runner } from "../src/cli.ts";
import { obj, stackOf } from "../src/github.ts";
import { createForge, type Host } from "../src/index.ts";
import { change } from "../src/links.ts";

const repo = { host: "github.com", owner: "cat", name: "demo" },
  scope = { repo, account: "cat" },
  pull = { ...scope, number: 7 };
const head = "a".repeat(40),
  base = "b".repeat(40),
  revision = { number: 7, head, base };
const version = (v: { planId: string; version: string }) => ({
  actionId: randomUUID(),
  planId: v.planId,
  version: v.version,
});
const pageInfo = { hasNextPage: false, endCursor: "" };
const message = (id: string, body: string, login = "other") => ({
  id,
  body,
  author: { login },
  createdAt: "2026-02-02",
  diffHunk: "@@ -37 +37,2 @@\n let item;\n+item.value",
});
function reviewThread(id: string) {
  return {
    id,
    path: "a.ts",
    line: 38,
    originalLine: 37,
    diffSide: "RIGHT",
    isOutdated: false,
    isResolved: false,
    viewerCanResolve: true,
    viewerCanUnresolve: false,
    comments: { nodes: [message(`${id}c`, "这里要防止空值")], pageInfo: { ...pageInfo } },
  };
}
async function fixture(t: TestContext, sites?: Host["sites"]) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "oc-forge-")));
  const workDir = join(dir, "本地"),
    remote = join(dir, "remote");
  await mkdir(workDir);
  const win = process.platform === "win32";
  const gitPath =
    execFileSync(win ? "where.exe" : "which", ["git"], { encoding: "utf8" })
      .trim()
      .split(/\r?\n/)[0] ?? "";
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_GLOBAL: win ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "offline",
    GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_NAME: "offline",
    GIT_COMMITTER_EMAIL: "demo@example.invalid",
  };
  const run = (...args: string[]) =>
    execFileSync(gitPath, args, { cwd: workDir, encoding: "utf8", env }).trim();
  run("init", "--quiet", "--initial-branch=topic", "--template=");
  run("init", "--quiet", "--bare", "--template=", remote);
  const git = await createGit({
    gitPath,
    isTrusted: async (x) => x === workDir,
    copyOwner: async () => undefined,
    tasks: async () => [],
    exclusive: async (_root, fn) => fn(),
    async *snapshots() {},
    backup: async () => {},
    testRemoteRoot: dir,
  });
  const p = {
    id: "P",
    number: 7,
    title: "<script>伪标题</script>",
    author: { login: "other" },
    state: "OPEN",
    updatedAt: "2026-01-01",
    headRefOid: head,
    baseRefOid: base,
    headRefName: "topic",
    baseRefName: "main",
    body: "",
    headRef: { id: "ref" },
    headRepository: { nameWithOwner: "cat/demo" },
    repository: { nameWithOwner: "cat/demo" },
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    viewerCanUpdate: true,
    viewerCanComment: true,
    reviewThreads: { nodes: [] as ReturnType<typeof reviewThread>[], pageInfo: { ...pageInfo } },
    additions: 1,
    deletions: 0,
    files: { nodes: [{ path: "a.ts", viewerViewedState: "UNVIEWED" }] },
  };
  const r = {
    id: "R",
    nameWithOwner: "cat/demo",
    isArchived: false,
    isPrivate: true,
    viewerPermission: "WRITE",
    squashMergeAllowed: true,
    defaultBranchRef: { name: "main" },
    pullRequest: p,
    pullRequests: { nodes: [] as (typeof p)[] },
    base: { target: { oid: base } },
    source: { target: { oid: undefined as string | undefined } },
  };
  const control = {
    login: "cat",
    created: false,
    maintainers: false,
    lost: false,
    dropped: false,
    patch: "@@ -0,0 +1 @@\n+hello",
    reads: 0,
    concurrent: false,
    paged: false,
    truncated: false,
    writes: [] as unknown[],
    calls: [] as string[][],
    side: 0,
    notices: [] as string[],
  };
  const fake: Runner = async (args, opt) => {
    control.calls.push(args);
    const path = args.at(-1) ?? "",
      method = args[args.indexOf("--method") + 1];
    const reply = (v: unknown) => ({ out: JSON.stringify(v), code: 0, error: "offline" });
    if (path === "user") return reply({ login: control.login });
    if (path === "graphql" && String(obj(opt.input).query).startsWith("query")) {
      control.reads++;
      const { threadId, after } = obj(obj(opt.input).variables);
      const node = p.reviewThreads.nodes.find((x) => x.id === threadId);
      const data = { viewer: { login: control.login }, repository: r, nodes: [p], node };
      if (control.paged && String(obj(opt.input).query).includes("reviewThreads(")) {
        const nodes = p.reviewThreads.nodes.slice(after ? 1 : 0, after ? 2 : 1);
        const part = {
          nodes,
          pageInfo: { hasNextPage: !after || control.truncated, endCursor: "next" },
        };
        return reply({
          data: { ...data, repository: { ...r, pullRequest: { ...p, reviewThreads: part } } },
        });
      }
      if (node && after === "more")
        return reply({
          data: {
            ...data,
            node: { ...node, comments: { nodes: [message("last", "收到")], pageInfo } },
          },
        });
      return reply({ data });
    }
    const rights = () => ({
      node_id: p.id,
      head: { sha: p.headRefOid },
      base: { sha: p.baseRefOid },
      maintainer_can_modify: control.maintainers,
    });
    if (method === "GET") {
      if (path === "repos/cat/demo/pulls/7") return reply(rights());
      if (path === "repos/cat/demo")
        return control.created
          ? reply({ node_id: r.id, private: true, full_name: r.nameWithOwner })
          : { code: 1, error: "not_found", out: "" };
      if (path.includes("/pulls?")) return reply([{ node_id: p.id }]);
      if (path.includes("/files?"))
        return reply([
          {
            filename: "a.ts",
            sha: head,
            additions: 1,
            deletions: 0,
            patch: control.patch,
          },
        ]);
      if (path.includes("/runs?"))
        return reply({
          workflow_runs: [
            { id: 3, run_attempt: 1, head_sha: head, name: "check", conclusion: "failure" },
          ],
        });
      if (path.includes("/artifacts?")) return reply({ artifacts: [] });
      return reply([]);
    }
    control.writes.push(opt.input);
    if (control.dropped) return { out: "", error: "timeout", code: 1 };
    if (path === "graphql") {
      const input = obj(obj(obj(opt.input).variables).input);
      const thread = p.reviewThreads.nodes.find(
        (t) => t.id === (input.threadId ?? input.pullRequestReviewThreadId),
      );
      if (thread) {
        const name = String(obj(opt.input).query).split("{")[1]?.split("(")[0] ?? "";
        if (name === "addPullRequestReviewThreadReply") {
          thread.comments.nodes.push(message(randomUUID(), String(input.body), control.login));
          if (control.concurrent) thread.comments.nodes.push(message(randomUUID(), "还有问题"));
        } else {
          assert.ok(["resolveReviewThread", "unresolveReviewThread"].includes(name));
          thread.isResolved = name === "resolveReviewThread";
          thread.viewerCanUnresolve = thread.isResolved;
          thread.viewerCanResolve = !thread.isResolved;
        }
        if (control.lost) return { out: "", error: "timeout", code: 1 };
        return reply({ data: { [name]: { clientMutationId: input.clientMutationId } } });
      }
    }
    if (
      method === "PATCH" &&
      path === "repos/cat/demo/pulls/7" &&
      typeof obj(opt.input).maintainer_can_modify === "boolean"
    ) {
      control.maintainers = !!obj(opt.input).maintainer_can_modify;
      if (control.lost) return { out: "", error: "timeout", code: 1 };
      return reply(rights());
    }
    if (path === "user/repos") {
      control.created = true;
      if (control.lost) return { out: "", error: "timeout", code: 1 };
      return reply({ node_id: r.id });
    }
    if (path.endsWith("/pulls")) {
      r.pullRequests.nodes.push(p);
      if (!control.lost)
        return reply({
          number: p.number,
          head: { sha: p.headRefOid },
          base: { sha: p.baseRefOid },
        });
    }
    if (path.endsWith("/merge")) p.state = "MERGED";
    if (control.lost) return { out: "", error: "timeout", code: 1 };
    return reply({ merged: true });
  };
  const task = {
    taskId: "t",
    workDir,
    projectDir: workDir,
    state: "completed",
    box: "active",
    agentId: "fake",
  } as Task;
  const host: Host = {
    sites,
    simulate: !!sites,
    gitPath,
    dir,
    home: dir,
    env: {},
    projects: [workDir],
    git: git.handlers,
    preparePull: git.preparePull,
    prepareReplay: git.prepareReplay,
    exclusive: async (_root, fn) => fn(),
    isTrusted: async (x) => x === workDir,
    fake,
    fixture: { repo, remote },
    engine: {
      subscribe: () => () => {},
      async request(q) {
        if (q.type === "tasks") return { type: "tasks", tasks: [task] };
        if (q.type === "agents") return { type: "agents", agents: [] };
        if (q.type === "mark_read")
          return { type: "receipt", commandId: q.commandId, status: "done" };
        if (q.type === "ask_side") control.side++;
        if (q.type === "branch" && q.copy?.base) {
          assert.equal(q.copy.baseCommit, p.headRefOid);
          assert.equal(run("cat-file", "-t", p.headRefOid), "commit");
          return { type: "receipt", commandId: q.commandId, status: "done" };
        }
        throw new Error("unexpected request");
      },
    },
  };
  let service = await createForge(host);
  service.subscribe((e) => {
    if (e.type === "notice") control.notices.push(e.reason);
  });
  t.after(async () => {
    await service.close();
    await git.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    f: service.handlers,
    mapLocalRemote(repo: ForgeRepo) {
      if (!host.fixture) throw Error("no remote");
      host.fixture.repo = repo;
    },
    p,
    r,
    control,
    workDir,
    run,
    remote,
    async restart() {
      await service.close();
      service = await createForge(host);
      return service.handlers;
    },
  };
}
test("确认前无写入，提交或账号变动、重复使用确认都会停下", async (t) => {
  const { f, p, control } = await fixture(t);
  const action = { kind: "comment" as const, ...revision, body: "--opt <b>$(echo)</b>" };
  const first = await f.plan({ ...scope, action });
  assert.equal(control.writes.length, 0);
  p.headRefOid = "c".repeat(40);
  await assert.rejects(f.execute(version(first)), { code: "stale_plan" });
  p.headRefOid = head;
  const second = await f.plan({ ...scope, action });
  control.login = "dog";
  await assert.rejects(f.execute(version(second)), { code: "account_mismatch" });
  control.login = "cat";
  const third = await f.plan({ ...scope, action });
  await f.execute(version(third));
  await assert.rejects(f.execute(version(third)), { code: "stale_plan" });
  assert.equal(control.writes.length, 1);
  assert.ok(control.calls.every((a) => !a.some((v) => v.includes("<") || v.includes("$(echo)"))));
});
test("超时会回查，未知评论跨重启也不重复发，合并按提交号确认", async (t) => {
  const { f, control, restart } = await fixture(t);
  control.lost = true;
  const action = { kind: "comment" as const, ...revision, body: "test" };
  const plan = await f.plan({ ...scope, action });
  assert.equal((await f.execute(version(plan))).outcome, "unknown");
  const other = await restart();
  assert.equal(
    (await other.execute(version(await other.plan({ ...scope, action })))).outcome,
    "unknown",
  );
  assert.equal(control.writes.length, 1);
  const merge = await other.plan({
    ...scope,
    action: { kind: "merge", ...revision, method: "squash" },
  });
  assert.equal((await other.execute(version(merge))).outcome, "merged");
  assert.deepEqual(control.writes[1], { sha: head, merge_method: "squash" });
});
test("看改动时代码原样显示，只改标题不会重写说明，真的令牌发不出去", async (t) => {
  const { f, p, control } = await fixture(t);
  const code = "@@ -0,0 +1 @@\n+const token = await read(); // password: none";
  control.patch = code;
  p.body = "本机先设 `API_KEY=demo`，password: 见内部文档";
  const d = await f.detail(pull);
  assert.equal(d.files[0]?.patch, code);
  assert.equal(d.body, p.body);
  const edit = { kind: "edit" as const, ...revision, title: "新标题", body: d.body };
  await f.execute(version(await f.plan({ ...scope, action: edit })));
  assert.deepEqual(control.writes, [{ title: "新标题" }]);
  await assert.rejects(f.plan({ ...scope, action: { ...edit, body: `ghp_${"a".repeat(36)}` } }), {
    code: "sensitive",
  });
});
test("合并时断线且没有合上，用户重新确认后能再试，不会一直卡在待核实", async (t) => {
  const { f, control } = await fixture(t);
  const action = { kind: "merge" as const, ...revision, method: "squash" as const };
  control.dropped = true;
  assert.equal((await f.execute(version(await f.plan({ ...scope, action })))).outcome, "unknown");
  control.dropped = false;
  assert.equal((await f.execute(version(await f.plan({ ...scope, action })))).outcome, "merged");
  assert.equal(control.writes.length, 2);
});
test("评审只接受这次改动的行，重跑核对次数，权限变化不能合并", async (t) => {
  const { f, r, control } = await fixture(t);
  const d = ForgeApi.methods.detail.output.parse(await f.detail(pull));
  assert.equal(d.title, "<script>伪标题</script>");
  const action = {
    kind: "review" as const,
    ...revision,
    body: "",
    lines: [{ path: "a.ts", side: "RIGHT" as const, line: 3, body: "这里" }],
    verdict: "COMMENT" as const,
  };
  await assert.rejects(f.plan({ ...scope, action }), { code: "stale_plan" });
  await assert.rejects(
    f.plan({ ...scope, action: { kind: "rerun", ...revision, runId: 3, attempt: 2 } }),
    { code: "forbidden" },
  );
  action.lines = [{ path: "a.ts", side: "RIGHT", line: 1, body: "这里" }];
  await f.execute(version(await f.plan({ ...scope, action })));
  assert.equal(obj(control.writes[0]).commit_id, head);
  const plan = await f.plan({ ...scope, action: { kind: "merge", ...revision, method: "squash" } });
  r.viewerPermission = "READ";
  await assert.rejects(f.execute(version(plan)), { code: "forbidden" });
});
test("建库后单独确认上传，扫描已删除的敏感文件，用本机裸仓库核对回执、创建副本", async (t) => {
  const { f, run, workDir, remote, p, control } = await fixture(t);
  await writeFile(join(workDir, ".env.old"), "fixture");
  run("add", ".");
  run("commit", "-qm", "first");
  run("rm", "--quiet", ".env.old");
  await writeFile(join(workDir, "a.ts"), "hello");
  run("add", ".");
  run("commit", "-qm", "second");
  const head = run("rev-parse", "HEAD"),
    taskId = "t";
  const publish = { kind: "publish" as const, taskId, head, public: true };
  const a = await f.plan({ ...scope, action: publish });
  assert.deepEqual(a.sensitive, [".env.old"]);
  assert.equal(a.commits.length, 2);
  await assert.rejects(f.execute({ ...version(a), checkedSensitive: true }), {
    code: "confirmation_required",
  });
  publish.public = false;
  const b = await f.plan({ ...scope, action: publish });
  assert.equal((await f.execute({ ...version(b), checkedSensitive: true })).outcome, "created");
  assert.equal(control.writes.length, 1);
  assert.equal(run("remote"), "");
  const upload = await f.plan({ ...scope, action: { kind: "upload", taskId, head } });
  assert.equal(upload.bind, true);
  assert.equal(
    (await f.execute({ ...version(upload), checkedSensitive: true })).outcome,
    "uploaded",
  );
  assert.equal(run(`--git-dir=${remote}`, "rev-parse", "refs/heads/topic"), head);
  p.headRefOid = head;
  const copy = await f.plan({ ...scope, action: { kind: "copy", number: 7, head, base, taskId } });
  assert.equal((await f.execute(version(copy))).outcome, "copied");
  assert.equal(run("branch", "--show-current"), "topic");
});
test("已有仓库沿用 Git 的上传计划，账号或版本改变后不发，重新预览后核实上传", async (t) => {
  const { f, run, workDir, remote, r, control } = await fixture(t);
  run("remote", "add", "origin", remote);
  await writeFile(join(workDir, "a.ts"), "first");
  run("add", ".");
  run("commit", "-qm", "first");
  const head = run("rev-parse", "HEAD");
  const action = { kind: "upload" as const, taskId: "t", head };
  const target = await f.target({ taskId: "t" });
  assert.equal(target.url, remote);
  assert.deepEqual(target.repo, repo);
  const plan = await f.plan({ ...scope, action });
  assert.equal(plan.bind, false);
  assert.equal(plan.commits.length, 1);
  control.login = "dog";
  await assert.rejects(f.execute(version(plan)), { code: "account_mismatch" });
  control.login = "cat";
  const next = await f.plan({ ...scope, action });
  r.source.target.oid = base;
  await assert.rejects(f.execute(version(next)), { code: "stale_plan" });
  assert.equal(run(`--git-dir=${remote}`, "for-each-ref"), "");
  r.source.target.oid = undefined;
  const approved = await f.plan({ ...scope, action });
  assert.equal((await f.execute(version(approved))).outcome, "uploaded");
  assert.equal(run(`--git-dir=${remote}`, "rev-parse", "refs/heads/topic"), head);
  r.source.target.oid = head;
  await assert.rejects(f.plan({ ...scope, action }), { code: "up_to_date" });
  await writeFile(join(workDir, "a.ts"), "second");
  run("commit", "-qam", "second");
  const second = run("rev-parse", "HEAD");
  const incremental = await f.plan({ ...scope, action: { ...action, head: second } });
  assert.equal(incremental.previous, head);
  assert.deepEqual(
    incremental.commits.map((c) => c.oid),
    [second],
  );
  assert.equal((await f.execute(version(incremental))).outcome, "uploaded");
  assert.equal(run(`--git-dir=${remote}`, "rev-parse", "refs/heads/topic"), second);
});
test("从任务开合并请求，未上传或目标改变时停下，丢失回执按两端版本找回并关联", async (t) => {
  const { f, p, r, run, workDir, remote, control } = await fixture(t);
  run("remote", "add", "origin", remote);
  await writeFile(join(workDir, "a.ts"), "first");
  run("add", ".");
  run("commit", "-qm", "first");
  const head = run("rev-parse", "HEAD");
  const action = {
    kind: "open",
    taskId: "t",
    head,
    baseBranch: "main",
    title: "--title 预约",
    maintainers: true,
    body: "<text>",
    draft: true,
  } as const;
  await assert.rejects(f.plan({ ...scope, action }), { code: "upload_first" });
  const upload = await f.plan({ ...scope, action: { kind: "upload", taskId: "t", head } });
  assert.equal((await f.execute(version(upload))).outcome, "uploaded");
  p.headRefOid = head;
  r.source.target.oid = head;
  const stale = await f.plan({ ...scope, action });
  r.base.target.oid = "c".repeat(40);
  await assert.rejects(f.execute(version(stale)), { code: "stale_plan" });
  assert.deepEqual(control.writes, []);
  r.base.target.oid = base;
  control.lost = true;
  const plan = await f.plan({ ...scope, action });
  assert.deepEqual(await f.execute(version(plan)), { outcome: "opened", number: 7, linked: true });
  assert.equal((await f.links({})).links[0]?.taskId, "t");
  assert.equal(control.calls.flat().includes(action.title), false);
  assert.equal(obj(control.writes[0]).draft, true);
  assert.equal(obj(control.writes[0]).maintainer_can_modify, true);
  const again = await f.plan({ ...scope, action });
  assert.equal(again.existing, 7);
  assert.equal((await f.execute(version(again))).outcome, "existing");
  assert.equal(control.writes.length, 1);
});
test("堆叠顺序同时核对分支与版本，合并只包含本层及下层，遇到分叉停止", async (t) => {
  const { f } = await fixture(t);
  const current = await f.detail(pull);
  const lower = {
    ...current,
    number: 6,
    head: current.base,
    headBranch: current.baseBranch,
    base: "1".repeat(40),
    baseBranch: "release",
  };
  const upper = {
    ...current,
    number: 8,
    base: current.head,
    baseBranch: current.headBranch,
    head: "2".repeat(40),
    headBranch: "follow",
  };
  const chain = stackOf(current, [upper, current, lower], repo);
  assert.deepEqual(
    chain.map((x) => x.number),
    [6, 7, 8],
  );
  assert.deepEqual(
    forgeLayers(chain, current.number, "merge").map((x) => x.number),
    [6, 7],
  );
  assert.deepEqual(
    forgeLayers(chain, current.number, "auto").map((x) => x.number),
    [6, 7, 8],
  );
  assert.deepEqual(forgeLayers(chain, 100, "merge"), []);
  assert.deepEqual(stackOf(current, [{ ...upper, base: current.base }], repo), []);
  assert.deepEqual(stackOf(current, [upper, { ...upper, number: 9 }], repo), []);
});
test("假时钟验证安静轮询只查概要，次数用完、到期或取消后不再读取", async (t) => {
  const { f, p, control } = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const s = { ...pull, taskId: "t" };
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  await f.link({ ...s, remove: false });
  await f.watch({ ...s, watch: { until: Date.now() + 720000, budget: 1, mode: "notify" } });
  const calls = control.calls.length;
  await advance(60000);
  assert.equal(control.calls.length - calls, 2);
  assert.deepEqual(control.notices, []);
  p.mergeable = "CONFLICTING";
  await advance(60000);
  assert.deepEqual(control.notices, ["conflict"]);
  assert.equal((await f.links({})).links[0]?.watch, undefined);
  const ended = control.calls.length;
  await advance(120000);
  assert.equal(control.calls.length, ended);
  await f.watch({ ...s, watch: { until: Date.now() + 30000, budget: 2, mode: "read" } });
  await advance(30000);
  assert.equal((await f.links({})).links[0]?.reason, "expired");
  await f.watch({ ...s, watch: { until: Date.now() + 720000, budget: 2, mode: "read" } });
  await f.watch({ ...s, watch: null });
  const stopped = control.calls.length;
  await advance(90000);
  assert.equal(control.calls.length, stopped);
  assert.equal(control.side, 0);
});
test("监听记录按账号分开，重启只提醒，无只读能力退回文件摘要", async (t) => {
  const { f, control, restart } = await fixture(t);
  const s = { ...pull, taskId: "t" };
  await f.link({ ...s, remove: false });
  await f.watch({ ...s, watch: { until: Date.now() + 300000, mode: "read", budget: 2 } });
  assert.equal((await f.assist({ ...s, head, base, kind: "guide" })).source, "files");
  assert.equal(control.side, 0);
  const g = await restart();
  assert.equal((await g.links({})).links[0]?.watch?.mode, "notify");
  const mark = {
    feedback: "a",
    state: "open",
    checks: "passed",
    decision: "approved",
    conflict: false,
    head,
  };
  assert.equal(change(mark, mark), undefined);
  assert.equal(change(mark, { ...mark, conflict: true }), "conflict");
  assert.equal(change(mark, { ...mark, feedback: "b" }), "feedback");
  assert.equal(change(mark, { ...mark, checks: "failed" }), "failed");
});

test("接着做会取未在本机的私有请求提交，拒绝错版，不改原分支", async (t) => {
  const { f, run, remote, p } = await fixture(t);
  run("commit", "--allow-empty", "-qm", "local");
  run("remote", "add", "origin", remote);
  const before = run("rev-parse", "HEAD");
  const tree = run(`--git-dir=${remote}`, "mktree");
  const head = run(`--git-dir=${remote}`, "commit-tree", tree, "-m", "remote");
  run(`--git-dir=${remote}`, "update-ref", "refs/pull/7/head", head);
  const plan = () =>
    f.plan({
      ...scope,
      action: { kind: "copy", taskId: "t", number: 7, head: p.headRefOid, base },
    });
  await assert.rejects(f.execute(version(await plan())), { code: "stale_plan" });
  p.headRefOid = run(`--git-dir=${remote}`, "commit-tree", tree, "-m", "new");
  run(`--git-dir=${remote}`, "update-ref", "refs/pull/7/head", p.headRefOid);
  assert.equal((await f.execute(version(await plan()))).outcome, "copied");
  assert.equal(run("rev-parse", "HEAD"), before);
  assert.equal(run("branch", "--list"), "* topic");
});

test("只去掉合并说明尾部明确的助手署名，保留真人，预览等于执行", async (t) => {
  const { f, p, control } = await fixture(t);
  const bot = "Co-authored-by: Claude <noreply@anthropic.com>";
  const human = "Co-authored-by: 人 <123+name@users.noreply.github.com>";
  const kept = [bot, "正文别改", "", human].join("\n");
  p.body = `${kept}\n${bot}`;
  const plan = await f.plan({
    ...scope,
    action: { kind: "merge", method: "squash", removeCredits: true, ...revision },
  });
  assert.equal(plan.mergeMessage, kept);
  await f.execute(version(plan));
  assert.equal(obj(control.writes[0]).commit_message, kept);
});
test("同仓库同分支自动关联，跨来源不同步，手工解除后不再关联", async (t) => {
  const { f, p, run, remote } = await fixture(t);
  run("commit", "--allow-empty", "-qm", "local");
  run("remote", "add", "origin", remote);
  const list = () => f.list({ ...scope, taskId: "t", page: 1 });
  p.headRepository.nameWithOwner = "fork/demo";
  assert.equal((await list()).pulls[0]?.ready, true);
  assert.deepEqual((await f.links({})).links, []);
  p.headRepository.nameWithOwner = "cat/demo";
  await list();
  assert.equal((await f.links({})).links[0]?.branch, "topic");
  await f.link({ ...pull, taskId: "t", remove: false, reviewTask: true });
  await list();
  assert.equal((await f.links({})).links[0]?.reviewTask, true);
  await f.link({ ...pull, taskId: "t", remove: true });
  p.mergeStateStatus = "BLOCKED";
  assert.equal((await list()).pulls[0]?.ready, false);
  assert.deepEqual((await f.links({})).links, []);
});

test("仅作者可单独授权或收回来源分支修改权，权限变化后重看，掉线回查不重发", async (t) => {
  const { f, p, control } = await fixture(t);
  const plan = (allow: boolean) =>
    f.plan({ ...scope, action: { kind: "maintainers", ...revision, allow } });
  p.headRepository.nameWithOwner = "fork/demo";
  await assert.rejects(plan(true), { code: "forbidden" });
  p.author.login = "cat";
  const stale = await plan(true);
  control.maintainers = true;
  await assert.rejects(f.execute(version(stale)));
  assert.deepEqual(control.writes, []);
  control.maintainers = false;
  const grant = await plan(true);
  assert.equal((await f.execute(version(grant))).outcome, "done");
  assert.equal((await f.detail(pull)).maintainerCanModify, true);
  const revoke = await plan(false);
  control.lost = true;
  assert.equal((await f.execute(version(revoke))).outcome, "done");
  assert.equal((await f.detail(pull)).maintainerCanModify, false);
  assert.deepEqual(control.writes, [
    { maintainer_can_modify: true },
    { maintainer_can_modify: false },
  ]);
  p.headRepository.nameWithOwner = "cat/demo";
  await assert.rejects(plan(true), { code: "forbidden" });
});
test("逐页读行评和回复，旧行、上下文和不完整提示都保留", async (t) => {
  const { f, p, control } = await fixture(t);
  const first = reviewThread("a");
  first.comments.pageInfo = { hasNextPage: true, endCursor: "more" };
  const old = { ...reviewThread("b"), diffSide: "LEFT", isOutdated: true };
  p.reviewThreads.nodes.push(first, old);
  control.paged = true;
  const d = await f.detail(pull);
  assert.deepEqual(
    d.threads.map((t) => [t.id, t.line, t.side, t.outdated]),
    [
      ["a", 38, "RIGHT", false],
      ["b", 37, "LEFT", true],
    ],
  );
  assert.equal(d.threads[0]?.comments[1]?.body, "收到");
  assert.match(d.threads[0]?.context ?? "", /item.value/);
  assert.ok(!d.incomplete.includes("threads"));
  control.truncated = true;
  assert.ok((await f.detail(pull)).incomplete.includes("threads"));
});
test("行评绑定到版本，回复丢回执先核实，解决后可重开，重放旧计划不再发", async (t) => {
  const { f, p, control } = await fixture(t);
  const thread = reviewThread("t1");
  p.reviewThreads.nodes.push(thread);
  const plan = async (resolved: boolean) => {
    const [x] = (await f.detail(pull)).threads;
    assert.ok(x);
    return f.plan({
      ...scope,
      action: {
        kind: "threads",
        ...revision,
        edits: [
          {
            threadId: x.id,
            version: x.version,
            body: resolved ? "已改，见 abc1234" : undefined,
            resolved,
          },
        ],
      },
    });
  };
  const a = await plan(true);
  assert.equal(a.threadTargets?.[0]?.line, 38);
  thread.comments.nodes.push(message("n", "新意见"));
  await assert.rejects(f.execute(version(a)), { code: "stale_plan" });
  assert.equal(control.writes.length, 0);
  control.lost = true;
  const b = await plan(true);
  const r = await f.execute(version(b));
  assert.equal(r.outcome, "done");
  assert.equal(thread.isResolved, true);
  await assert.rejects(f.execute(version(b)), { code: "stale_plan" });
  assert.equal(control.writes.length, 2);
  assert.equal((await f.execute(version(await plan(false)))).outcome, "done");
  assert.equal(thread.isResolved, false);
  assert.equal(control.writes.length, 3);
});
for (const mode of ["dropped", "concurrent"] as const)
  test(`回复未送达或跟进期间有新意见时不解决、不继续批量操作 ${mode}`, async (t) => {
    const { f, p, control } = await fixture(t);
    p.reviewThreads.nodes.push(reviewThread("a"), reviewThread("b"));
    control[mode] = true;
    const edits = (await f.detail(pull)).threads.map((t) => ({
      threadId: t.id,
      version: t.version,
      body: "已改",
      resolved: true,
    }));
    const plan = () => f.plan({ ...scope, action: { ...revision, kind: "threads", edits } });
    const r = await f.execute(version(await plan()));
    assert.equal(r.outcome, "unknown");
    assert.equal(r.threads?.[0]?.replied, mode === "concurrent");
    assert.equal(
      p.reviewThreads.nodes.some((t) => t.isResolved),
      false,
    );
    if (mode === "dropped") await f.execute(version(await plan()));
    assert.equal(control.writes.length, 1);
  });
test("监看把他人的新行评和跟帖计作新动静，自己的不计", async (t) => {
  const { f, p, control } = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const s = { ...pull, taskId: "t" };
  const tick = async () => {
    t.mock.timers.tick(60000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  await f.link({ ...s, remove: false });
  await f.watch({ ...s, watch: { until: Date.now() + 720000, mode: "notify", budget: 3 } });
  const x = reviewThread("1");
  p.reviewThreads.nodes.push(x);
  await tick();
  x.comments.nodes.push(message("2", "答复", "cat"));
  await tick();
  assert.deepEqual(control.notices, ["feedback"]);
  x.comments.nodes.push(message("3", "继续"));
  await tick();
  assert.deepEqual(control.notices, ["feedback", "feedback"]);
});

test("app 先读未解决讨论，按段拼回，回复两条并解决只核对一次", async (t) => {
  const { pullsAction } = await import("../../mcp/src/app-remote.ts");
  const { f, p, control, workDir } = await fixture(t);
  const first = reviewThread("A"),
    second = reviewThread("B");
  second.comments.nodes.push(message("b", "长".repeat(25000)));
  p.reviewThreads.nodes.push({ ...reviewThread("Z"), isResolved: true }, first, second);
  const api = {
    ...f,
    target: async () => ({ workDir, repo }),
    connection: async () => ({
      host: repo.host,
      active: scope.account,
      api: "ok" as const,
      installed: true,
      git: "verified" as const,
      accounts: [],
    }),
  };
  let cards = 0;
  const actor = {
    task: { taskId: "t", workDir } as Task,
    guard: () => {},
    signal: new AbortController().signal,
    ask: async (card: { detail: string; external?: boolean }) => {
      cards++;
      assert.equal(card.external, true);
      assert.match(card.detail, /a.ts.*38.*已改 A.*标为已解决.*已改 B.*标为已解决/s);
      assert.equal(control.writes.length, 0);
    },
  };
  let offset: number | undefined = 0,
    body = "";
  while (offset !== undefined) {
    const part = await pullsAction(api, { name: "read_pull", args: { number: 7, offset } }, actor);
    assert.ok("fragment" in part && part.fragment);
    body += part.fragment;
    offset = part.next?.offset;
  }
  const { threads } = ForgeApi.methods.detail.output.parse({ ...JSON.parse(body), checkedAt: 1 });
  assert.deepEqual(
    threads.map((x) => x.id),
    ["A", "B", "Z"],
  );
  const replies = threads
    .slice(0, 2)
    .map((x) => ({ threadId: x.id, version: x.version, body: `已改 ${x.id}`, resolve: true }));
  const receipt = await pullsAction(
    api,
    { name: "reply_pull", args: { number: 7, replies } },
    actor,
  );
  assert.ok("outcome" in receipt && receipt.outcome === "done");
  assert.equal(cards, 1);
  assert.equal(control.writes.length, 4);
  assert.ok(first.isResolved && second.isResolved);
});

test("行评缺少原始片段时按左右侧补上差异代码，过时讨论不借用新行", async (t) => {
  const { f, p, control } = await fixture(t);
  control.patch = "@@ -37,2 +37,2 @@\n const a=1;\n-old();\n+newValue();";
  const current = reviewThread("right");
  current.comments.nodes = [{ ...message("one", "补检查"), diffHunk: "" }];
  const left = { ...current, id: "left", diffSide: "LEFT" };
  p.reviewThreads.nodes.push(current, left, { ...current, id: "changed", isOutdated: true });
  const { threads } = await f.detail(pull);
  assert.match(threads[0]?.context ?? "", /\+newValue\(\);$/);
  assert.match(threads[1]?.context ?? "", /-old\(\);$/);
  assert.equal(threads[2]?.context, "");
});

const siteProject = {
  kind: "gitlab" as const,
  origin: "https://code.example.invalid:9443",
  owner: "shop/team",
  name: "store",
  write: true,
  issues: false,
};
const gitlabPull = {
  iid: 7,
  id: 93,
  author: { username: "cat" },
  title: "会员价",
  state: "opened",
  diff_refs: { base_sha: base, head_sha: head },
  source_branch: "feature",
  target_branch: "main",
  description: "请核对",
  updated_at: "2026-01-01",
};
function memory() {
  const values = new Map<string, string>();
  const vault: NonNullable<NonNullable<Host["sites"]>["vault"]> = async (input) => {
    if (input.action === "put") values.set(input.name, input.value);
    if (input.action === "delete") values.delete(input.name);
    return { storage: "encrypted", value: values.get(input.name) };
  };
  return { vault, values };
}
test("自建 GitLab 多级组使用 glab，核对身份、版本、评论回执，断开后不再访问", async (t) => {
  const notes: unknown[] = [];
  let user = "cat",
    posts = 0,
    sha = head;
  const { f, restart } = await fixture(t, {
    run: (name) => async (args, options) => {
      assert.equal(name, "glab");
      assert.equal(args[2], "code.example.invalid:9443");
      const path = args.at(-1) ?? "";
      const p = { ...gitlabPull, diff_refs: { base_sha: base, head_sha: sha } };
      const ok = (data: unknown) => ({ out: JSON.stringify(data), code: 0, error: "" });
      if (path === "user") return ok({ username: user });
      assert.ok(path.startsWith("projects/shop%2Fteam%2Fstore"));
      if (!path.includes("/merge_requests")) return ok({ id: 1, visibility: "private" });
      if (path.includes("/diffs?"))
        return ok([{ old_path: "价格", new_path: "价格", diff: "@@ -1 +1 @@\n-1\n+2" }]);
      if (path.includes("/pipelines?")) return ok([{ ref: "feature", sha, status: "success" }]);
      if (path.includes("/notes?")) return ok(notes);
      if (path.endsWith("/notes")) {
        assert.equal(args[4], "POST");
        posts++;
        notes.unshift({ author: { username: user }, id: posts, body: obj(options.input).body });
        throw Error("lost reply");
      }
      return ok(path.endsWith("/7") ? p : [p]);
    },
  });
  const item = await f.connectSite(siteProject),
    s = { repo: item.repo, account: item.account };
  assert.equal((await f.list({ ...s, page: 1 })).pulls[0]?.title, "会员价");
  const d = await f.detail({ ...s, number: 7 });
  assert.equal(d.checks, "passed");
  assert.equal(d.files[0]?.additions, 1);
  assert.deepEqual(d.access.abilities, ["read", "comment"]);
  const input = { ...s, action: { ...revision, kind: "comment" as const, body: "很好" } };
  const old = await f.plan(input);
  sha = "c".repeat(40);
  await assert.rejects(f.execute(version(old)), { code: "stale_plan" });
  sha = head;
  user = "other";
  await assert.rejects(f.plan(input), { code: "account_mismatch" });
  user = "cat";
  assert.equal(posts, 0);
  assert.equal((await f.execute(version(await f.plan(input)))).outcome, "done");
  assert.equal(posts, 1);
  const again = await restart();
  assert.equal((await again.sites({})).sites.length, 1);
  await again.forgetSite({ id: item.repo.site.id });
  await assert.rejects(again.list({ ...s, page: 1 }), { code: "login_required" });
});
test("只在加密服务可用时保存令牌，拒绝替换域名、跨站和未授权评论", async (t) => {
  const { vault, values } = memory();
  const { f } = await fixture(t, {
    vault,
    send: async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.equal(new Headers(init.headers).get("PRIVATE-TOKEN"), "fake-only");
      assert.ok(url.startsWith(`${siteProject.origin}/company/api/v4/`));
      return Response.json(
        url.endsWith("/user")
          ? { username: "cat" }
          : url.endsWith("/7")
            ? gitlabPull
            : url.includes("/merge_requests")
              ? []
              : { id: 4 },
      );
    },
  });
  const row = await f.connectSite({
    ...siteProject,
    origin: `${siteProject.origin}/company`,
    secret: "fake-only",
    write: false,
  });
  assert.equal(values.size, 1);
  assert.ok(!JSON.stringify(await f.sites({})).includes("fake-only"));
  await assert.rejects(
    f.plan({
      repo: row.repo,
      account: row.account,
      action: { kind: "comment", ...revision, body: "hi" },
    }),
    { code: "forbidden" },
  );
  await assert.rejects(
    f.list({ repo: { ...row.repo, host: "other.example.invalid" }, account: row.account, page: 1 }),
    { code: "account_mismatch" },
  );
  await f.forgetSite({ id: row.repo.site.id });
  assert.equal(values.size, 0);
});

for (const kind of ["gitea", "forgejo"] as const)
  test(`${kind} 读取文件、检查、意见并确认后评论`, async (t) => {
    const { vault } = memory();
    const sent: unknown[] = [];
    const { f } = await fixture(t, {
      vault,
      send: async (url, init) => {
        assert.equal(new Headers(init.headers).get("authorization"), "token offline");
        const path = new URL(url).pathname;
        const p = {
          id: 1,
          number: 7,
          title: "会员价",
          user: { login: "cat" },
          base: { sha: base, ref: "main" },
          head: { sha: head, ref: "price" },
        };
        if (init.method === "POST") {
          sent.push(JSON.parse(String(init.body)));
          return Response.json({ id: 123 });
        }
        if (path.endsWith("/user")) return Response.json({ login: "cat" });
        if (path.endsWith("/pulls")) return Response.json([p]);
        if (path.endsWith("/files")) return Response.json([{ filename: "商品", additions: 3 }]);
        if (path.endsWith("/status"))
          return Response.json({ statuses: [{ context: "test", status: "failure" }] });
        if (path.endsWith("/comments"))
          return Response.json([{ id: 2, user: p.user, body: "已看过" }]);
        return Response.json(p);
      },
    });
    const { repo, account } = await f.connectSite({
      ...siteProject,
      kind,
      owner: "shop",
      secret: "offline",
    });
    const s = { repo, account };
    assert.equal((await f.list({ ...s, page: 1 })).pulls[0]?.head, head);
    const d = await f.detail({ ...s, number: 7 });
    assert.equal(d.files[0]?.additions, 3);
    assert.equal(d.checks, "failed");
    assert.equal(d.timeline[0]?.body, "已看过");
    const plan = await f.plan({ ...s, action: { kind: "comment", ...revision, body: "通过" } });
    assert.equal(sent.length, 0);
    assert.equal((await f.execute(version(plan))).outcome, "done");
    assert.deepEqual(sent, [{ body: "通过" }]);
  });

test("Bitbucket Cloud 固定 API 地址，分页只读页码，令牌不跟随返回链接", async (t) => {
  const { vault } = memory();
  const p = {
    id: 7,
    title: "会员价",
    author: { display_name: "cat" },
    source: { commit: { hash: head }, branch: { name: "price" } },
    destination: { commit: { hash: base }, branch: { name: "main" } },
  };
  const { f } = await fixture(t, {
    vault,
    send: async (url, init) => {
      assert.ok(url.startsWith("https://api.bitbucket.org/2.0/"));
      assert.equal(
        new Headers(init.headers).get("authorization"),
        `Basic ${Buffer.from("a@test.invalid:fake").toString("base64")}`,
      );
      const path = new URL(url).pathname;
      if (path.endsWith("/user")) return Response.json({ uuid: "{cat}" });
      if (path.endsWith("/pullrequests"))
        return Response.json({ values: [p], next: "https://other.invalid/" });
      if (path.includes("diffstat"))
        return Response.json({ values: [{ new: { path: "price" }, lines_added: 5 }] });
      if (path.endsWith("/statuses"))
        return Response.json({ values: [{ name: "test", state: "SUCCESSFUL" }] });
      if (path.endsWith("/comments"))
        return Response.json({ values: [{ id: 2, user: p.author, content: { raw: "好" } }] });
      return Response.json({ ...p, uuid: "1" });
    },
  });
  const { repo, account } = await f.connectSite({
    ...siteProject,
    kind: "bitbucket",
    origin: "https://bitbucket.org",
    owner: "team",
    secret: "a@test.invalid:fake",
  });
  const list = await f.list({ repo, account, page: 1 });
  assert.equal(list.more, true);
  assert.equal(list.pulls[0]?.number, 7);
  const d = await f.detail({ repo, account, number: 7 });
  assert.equal(d.checks, "passed");
  assert.equal(d.additions, 5);
  assert.equal(d.timeline[0]?.body, "好");
});

test("Bitbucket 企业版保留安装路径和项目键，检查和评论按提交取", async (t) => {
  const { vault } = memory();
  const p = {
    id: 7,
    title: "会员价",
    author: { user: { name: "cat" } },
    fromRef: { latestCommit: head, displayId: "price" },
    toRef: { latestCommit: base, displayId: "main" },
  };
  const { f } = await fixture(t, {
    vault,
    send: async (url, init) => {
      assert.ok(url.startsWith(`${siteProject.origin}/code/rest/api/latest/`));
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer offline");
      if (url.includes("/profile/"))
        return Response.json({ values: [] }, { headers: { "X-AUSERNAME": "cat" } });
      if (url.includes("/activities"))
        return Response.json({ values: [{ comment: { id: 1, text: "好" } }] });
      if (url.includes("/changes"))
        return Response.json({ values: [{ path: { toString: "price" } }] });
      if (url.includes("/builds"))
        return Response.json({ values: [{ name: "test", state: "SUCCESSFUL" }] });
      if (url.includes("/pull-requests?")) return Response.json({ values: [p], isLastPage: true });
      return Response.json(p);
    },
  });
  const { repo, account } = await f.connectSite({
    ...siteProject,
    kind: "bitbucketDC",
    origin: `${siteProject.origin}/code`,
    owner: "SHOP",
    secret: "offline",
  });
  assert.equal(account, "cat");
  assert.equal((await f.list({ repo, account, page: 1 })).pulls[0]?.number, 7);
  const d = await f.detail({ repo, account, number: 7 });
  assert.equal(d.checks, "passed");
  assert.equal(d.files[0]?.path, "price");
  assert.equal(d.timeline[0]?.body, "好");
});

test("Azure DevOps 沿用 az，限制组织和项目，把讨论和检查归到同一请求", async (t) => {
  const p = {
    pullRequestId: 7,
    title: "会员价",
    createdBy: { displayName: "cat" },
    lastMergeSourceCommit: { commitId: head },
    lastMergeTargetCommit: { commitId: base },
    sourceRefName: "refs/heads/price",
    targetRefName: "refs/heads/main",
    status: "active",
  };
  const { f } = await fixture(t, {
    run: (tool) => async (args) => {
      assert.equal(tool, "az");
      assert.equal(args[1], "get-access-token");
      return { out: "fake-azure", code: 0, error: "" };
    },
    send: async (url, init) => {
      assert.ok(url.startsWith("https://dev.azure.com/shop/"));
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer fake-azure");
      if (url.includes("connectionData"))
        return Response.json({ authenticatedUser: { id: "cat" } });
      if (url.includes("/threads?"))
        return Response.json({ value: [{ id: 1, comments: [{ id: 2, content: "核对" }] }] });
      if (url.includes("/changes?"))
        return Response.json({ changeEntries: [{ item: { path: "/price" } }] });
      if (url.includes("/iterations?")) return Response.json({ value: [{ id: 1 }] });
      if (url.includes("/statuses?"))
        return Response.json({ value: [{ context: { name: "test" }, state: "succeeded" }] });
      if (url.includes("/pullrequests?")) return Response.json({ value: [p] });
      return Response.json({ ...p, id: "project" });
    },
  });
  const { repo, account } = await f.connectSite({
    ...siteProject,
    kind: "azure",
    origin: "https://dev.azure.com",
  });
  assert.equal((await f.list({ repo, account, page: 1 })).pulls[0]?.number, 7);
  const d = await f.detail({ repo, account, number: 7 });
  assert.equal(d.files[0]?.path, "/price");
  assert.equal(d.timeline[0]?.body, "核对");
  assert.equal(d.checks, "passed");
  await assert.rejects(f.connectSite({ ...siteProject, kind: "azure" }), { code: "invalid_url" });
});

const hostedPull = {
  id: 7,
  number: 7,
  title: "会员价",
  author: "cat",
  headSha: head,
  baseSha: base,
  head: "price",
  base: "main",
};
test("GitCafe 用已有 cafe 会话查询本人和仓库，所有请求限定已选站点", async (t) => {
  const { f } = await fixture(t, {
    run: (tool) => async (args) => {
      assert.equal(tool, "cafe");
      assert.equal(args[3], `${siteProject.origin}/api`);
      const path = args[1] ?? "";
      const value =
        path === "/auth/principal"
          ? { user: { username: "cat" } }
          : path.includes("/pulls?")
            ? { pulls: [hostedPull] }
            : path.endsWith("/7")
              ? { pull: hostedPull }
              : path.includes("/comments")
                ? [{ id: 1, body: "核对" }]
                : path.endsWith("store")
                  ? { id: 2 }
                  : [];
      return { out: JSON.stringify(value), code: 0, error: "" };
    },
  });
  const { repo, account } = await f.connectSite({ ...siteProject, kind: "gitcafe", owner: "shop" });
  assert.equal((await f.list({ repo, account, page: 1 })).pulls[0]?.number, 7);
  const d = await f.detail({ repo, account, number: 7 });
  assert.equal(d.timeline[0]?.body, "核对");
  assert.deepEqual(d.access.abilities, ["read"]);
});

test("Cursor Origin 只接受固定的只读命令，镜像引导回 GitHub", async (t) => {
  let mirror = false;
  const { f } = await fixture(t, {
    run: (name) => async (args) => {
      assert.equal(name, "origin");
      const ok = (v: unknown) => ({ code: 0, error: "", out: JSON.stringify(v) });
      if (args[0] === "auth") return ok({ user: { id: "cat" } });
      assert.ok(args.includes("shop/store"));
      if (args[0] === "repo")
        return ok({ name: "store", mirrorStatus: mirror ? "inbound" : "no-mirror" });
      if (args.at(-1) === "help") return ok(Object.keys(hostedPull));
      if (args[1] === "list") return ok([hostedPull]);
      assert.equal(args[1], "view");
      return ok({ ...hostedPull, comments: [{ id: 2, body: "核对" }] });
    },
  });
  const input = {
    ...siteProject,
    origin: "https://cursor.com",
    owner: "shop",
    kind: "origin" as const,
  };
  const { account, repo } = await f.connectSite(input);
  assert.equal((await f.list({ account, repo, page: 1 })).pulls[0]?.title, "会员价");
  assert.equal((await f.detail({ account, repo, number: 7 })).timeline[0]?.body, "核对");
  mirror = true;
  await assert.rejects(f.connectSite(input), { code: "github_mirror" });
});

test("TanStack Source 用 src api 读游标和版本，隐藏的来源不冒充可用", async (t) => {
  const { f } = await fixture(t, {
    run: (name) => async (args) => {
      assert.equal(name, "src");
      const path = args[1] ?? "";
      const value =
        path === "user"
          ? { username: "cat" }
          : path.includes("cursor=")
            ? { items: [] }
            : path.includes("/pulls?")
              ? { items: [hostedPull, { ...hostedPull, headSha: null }], next: "a&b" }
              : path.endsWith("/files")
                ? { files: [{ path: "price", additions: 3 }] }
                : path.endsWith("/checks")
                  ? { checks: [{ name: "test", state: "success" }] }
                  : path.includes("/issues/")
                    ? { timeline: [{ id: 2, body: "核对" }] }
                    : path.endsWith("/7")
                      ? hostedPull
                      : { id: 1 };
      return { out: JSON.stringify(value), code: 0, error: "" };
    },
  });
  const { repo, account } = await f.connectSite({
    ...siteProject,
    origin: "https://source.tanstack.com",
    owner: "shop",
    kind: "tanstack",
  });
  assert.equal((await f.list({ repo, account, page: 1 })).pulls.length, 1);
  assert.equal((await f.list({ repo, account, page: 2 })).more, false);
  const d = await f.detail({ repo, account, number: 7 });
  assert.equal(d.timeline[0]?.body, "核对");
  assert.equal(d.additions, 3);
  assert.equal(d.checks, "passed");
});

test("发布到明确选中的 GitLab 仓库，核对公开历史和两端分支后仅建一次合并请求", async (t) => {
  let sha = head;
  let target = base;
  let writes = 0;
  const { f, workDir, run, remote, mapLocalRemote, control } = await fixture(t, {
    run: (name) => async (args, options) => {
      assert.equal(name, "glab");
      const path = args.at(-1) ?? "";
      const ok = (data: unknown) => ({ out: JSON.stringify(data), code: 0, error: "" });
      if (path === "user") return ok({ username: "cat" });
      if (path.includes("/repository/branches/"))
        return ok({ commit: { id: path.endsWith("/topic") ? sha : target } });
      if (!path.includes("/merge_requests"))
        return ok({ id: 1, visibility: "public", default_branch: "main" });
      const p = {
        ...gitlabPull,
        sha,
        source_branch: "topic",
        source_project_id: 1,
        target_project_id: 1,
        diff_refs: { base_sha: target, head_sha: sha },
      };
      if (path.endsWith("/merge_requests") && args[4] === "POST") {
        assert.equal(obj(options.input).title, "Draft: 会员价");
        writes++;
        return ok(p);
      }
      if (path.endsWith("/7")) return ok(p);
      if (path.includes("state=opened") && writes) return ok([p]);
      return ok([]);
    },
  });
  const { repo, account } = await f.connectSite({ ...siteProject, publish: true });
  const s = { repo, account },
    taskId = "t";
  assert.equal(siteGitUrl(repo), "https://code.example.invalid:9443/shop/team/store.git");
  await writeFile(join(workDir, "a.ts"), "first");
  run("add", ".");
  run("commit", "-qm", "first");
  sha = run("rev-parse", "HEAD");
  run("remote", "add", "origin", siteGitUrl(repo) ?? "");
  assert.deepEqual((await f.target({ taskId })).repo, repo);
  run("remote", "remove", "origin");
  mapLocalRemote(repo);
  const prepare = () => f.plan({ ...s, action: { kind: "upload", taskId, head: sha } });
  const before = await prepare();
  assert.equal(before.bind, true);
  assert.equal(before.private, false);
  await assert.rejects(f.execute(version(before)), { code: "confirmation_required" });
  assert.equal(run("remote"), "");
  const receipt = await f.execute({ ...version(await prepare()), confirmPublic: true });
  assert.equal(receipt.outcome, "uploaded");
  assert.equal(run(`--git-dir=${remote}`, "rev-parse", "refs/heads/topic"), sha);
  const action = {
    kind: "open" as const,
    taskId,
    head: sha,
    baseBranch: "main",
    title: "会员价",
    body: "说明",
    draft: true,
  };
  const plan = await f.plan({ ...s, action });
  target = "c".repeat(40);
  await assert.rejects(f.execute(version(plan)), { code: "stale_plan" });
  assert.equal(writes, 0);
  const open = async () => f.execute(version(await f.plan({ ...s, action })));
  assert.equal((await open()).outcome, "opened");
  assert.equal((await open()).outcome, "existing");
  assert.equal(writes, 1);
  assert.equal(control.calls.length, 0);
});
