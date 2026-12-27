import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Command, EngineEvent, Request, TaskState } from "@olivercode/contracts";
import { type SnapshotOptions, Snapshots } from "@olivercode/snapshots";
import { type Script, testingAgent, trace } from "@olivercode/testing-agent";
import { openEngine } from "../src/index.ts";

const gitPath =
  execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)[0] ?? "";
function temporary(t: TestContext, close?: () => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "engine-"));
  mkdirSync(join(root, "project"));
  t.after(async () => {
    try {
      await close?.();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  return root;
}
async function fixture(t: TestContext, script: Script, concurrency = 3, existing?: string) {
  const root = existing ?? temporary(t, async () => engine?.close());
  const projectDir = join(root, "project");
  const dataDir = join(root, "data");
  const agentDir = join(root, "agent");
  const options = {
    dataDir,
    gitPath,
    concurrency,
    agents: new Map([["test", testingAgent(agentDir, script)]]),
  };
  let engine = await openEngine(options);
  if (existing) t.after(async () => engine.close());
  const send = (c: Request) => engine.request(c);
  const conversation = async (taskId = "t") => {
    const res = await send({ type: "conversation", taskId });
    assert.ok(res.type === "conversation");
    return res;
  };
  const wait = async (state: TaskState, taskId = "t") => {
    await t.waitFor(async () => assert.equal((await conversation(taskId)).task.state, state), {
      timeout: 12000,
      interval: 15,
    });
    return conversation(taskId);
  };
  const trust = (folder = projectDir) =>
    send({ type: "trust", commandId: `trust-${folder}`, projectDir: folder });
  const create = (taskId = "t", folder = projectDir) =>
    send({
      type: "create",
      commandId: `create-${taskId}`,
      agentId: "test",
      projectDir: folder,
      taskId,
      text: "开始",
    });
  const reopen = async () => {
    await engine.close();
    engine = await openEngine(options);
  };
  return { send, conversation, wait, trust, create, root, projectDir, agentDir, reopen, engine };
}

test("no startup before trust, exactly once command, approvals, question, undo conflict, redo and replay", async (t) => {
  const { send, wait, trust, create, projectDir, agentDir, engine, reopen } = await fixture(t, {
    turns: [
      [
        { op: "tool" },
        { op: "permission" },
        { op: "question" },
        { op: "write", name: "文件", text: "AI\r\n" },
        { op: "quota" },
        { op: "text", text: "完成" },
        { op: "cursor" },
      ],
    ],
  });
  const events: EngineEvent[] = [];
  const off = engine.subscribe((e) => events.push(e));
  writeFileSync(join(projectDir, "文件"), "初始");
  await assert.rejects(create(), /untrusted_project/);
  await assert.rejects(
    send({ type: "inspect", commandId: "inspect", projectDir, agentId: "test" }),
    /untrusted_project/,
  );
  assert.deepEqual(trace(agentDir), []);
  await trust();
  const receipts = await Promise.all([create(), create(), create()]);
  assert.deepEqual(receipts[0], receipts[1]);
  const first = await wait("awaiting_approval");
  assert.equal(first.task.workDir, first.task.projectDir);
  await assert.rejects(
    send({ type: "stop", taskId: "t", commandId: "create-t" }),
    /command_id_reused/,
  );
  const a = first.entries.find((e) => e.kind === "approval");
  assert.ok(a);
  await assert.rejects(
    send({
      type: "approve",
      taskId: "t",
      requestId: a.approval.requestId,
      optionId: "invalid",
      commandId: "invalid",
    }),
    /unknown_option/,
  );
  await send({ type: "steer", commandId: "extra", taskId: "t", text: "补充" });
  const approve: Command = {
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: a.approval.requestId,
    optionId: "allow:1",
  };
  await Promise.all([send(approve), send(approve)]);
  const second = await wait("awaiting_answer");
  const q = second.entries.find((e) => e.kind === "question");
  assert.ok(q);
  await send({
    type: "answer",
    commandId: "answer",
    taskId: "t",
    requestId: q.question.requestId,
    answer: { name: "文件" },
  });
  const finished = await wait("completed");
  assert.equal(trace(agentDir).filter((line) => line === "prompt").length, 1);
  assert.equal(finished.task.quota.kind, "known");
  assert.ok(finished.entries.some((e) => e.kind === "tool" && e.status === "completed"));
  assert.ok(finished.entries.some((e) => e.kind === "cursor" && e.cursor.canFork));
  const identity = { taskId: "t", turnId: first.task.turnId };
  const changes = await send({ type: "changes", ...identity });
  assert.ok(changes.type === "changes");
  assert.deepEqual(
    changes.changes.map((c) => c.path),
    ["文件"],
  );
  const diff = await send({ type: "diff", ...identity, path: "文件" });
  assert.ok(diff.type === "diff");
  assert.equal(diff.after, "AI\r\n");
  writeFileSync(join(projectDir, "文件"), "manual");
  const undo = await send({ type: "undo", commandId: "undo", ...identity });
  assert.ok(undo.type === "receipt" && undo.status === "conflict");
  assert.deepEqual(undo.conflicts, ["文件"]);
  await send({ type: "undo", commandId: "force", overwrite: ["文件"], ...identity });
  assert.equal(readFileSync(join(projectDir, "文件"), "utf8"), "初始");
  await send({ type: "redo", commandId: "redo", ...identity });
  assert.equal(readFileSync(join(projectDir, "文件"), "utf8"), "manual");
  off();
  await reopen();
  const page = await send({ type: "events", after: events[3]?.seq ?? 0, limit: 1000 });
  assert.ok(page.type === "events");
  assert.deepEqual(JSON.parse(JSON.stringify(events.slice(4))), page.events);
  await create();
  assert.equal(trace(agentDir).filter((line) => line === "prompt").length, 1);
  await send({
    type: "fork",
    commandId: "fork",
    taskId: "t",
    newTaskId: "child",
    cursorId: "cursor-1",
    text: "从这里开始",
  });
  assert.notEqual((await wait("completed", "child")).task.sessionId, finished.task.sessionId);
  assert.ok(trace(agentDir).includes(`fork ${finished.task.sessionId}`));
});
test("no automatic retry or account switch on quota or login errors, resume the same session on explicit continue", async (t) => {
  const resetsAt = "2027-01-01T12:00:00Z";
  const { send, trust, wait, create, agentDir, reopen } = await fixture(t, {
    turns: [
      [{ op: "tool" }, { op: "limit", resetsAt }],
      [{ op: "login" }],
      [{ op: "text", text: "完成" }],
    ],
  });
  await trust();
  await create();
  const exhausted = await wait("quota_exhausted");
  assert.equal(exhausted.task.resetsAt, resetsAt);
  assert.ok(exhausted.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  await reopen();
  assert.equal((await wait("quota_exhausted")).task.resetsAt, resetsAt);
  assert.equal(trace(agentDir).filter((line) => line === "prompt").length, 1);
  await send({ type: "continue", commandId: "resume", taskId: "t" });
  const login = await wait("login_required");
  assert.equal(login.task.sessionId, exhausted.task.sessionId);
  assert.equal(login.task.resetsAt, undefined);
  await send({ type: "continue", commandId: "resume2", taskId: "t" });
  const done = await wait("completed");
  assert.equal(done.turns.length, 3);
  assert.equal(done.task.sessionId, exhausted.task.sessionId);
  assert.equal(
    done.entries.some((e) => e.kind === "message" && e.text === "replay"),
    false,
  );
  assert.equal(trace(agentDir).filter((line) => line.startsWith("resume ")).length, 2);
});
for (const op of ["bad", "crash"] as const)
  test(`child ${op} yields a final snapshot and settles unfinished tools`, async (t) => {
    const { trust, create, wait } = await fixture(t, { turns: [[{ op: "tool" }, { op }]] });
    await trust();
    await create();
    const result = await wait("failed");
    assert.ok(result.turns[0]?.after);
    assert.ok(result.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  });
test("cancel pending permission, ignore late output and kill an uncooperative child tree", async (t) => {
  const { send, wait, trust, create, agentDir } = await fixture(t, {
    turns: [
      [{ op: "tool" }, { op: "permission" }],
      [{ op: "late" }],
      [{ op: "child" }, { op: "hang" }],
    ],
  });
  await trust();
  await create();
  await wait("awaiting_approval");
  await send({ type: "stop", commandId: "stop", taskId: "t" });
  const stopped = await wait("stopped");
  assert.ok(
    stopped.entries.some((e) => e.kind === "approval" && e.approval.status === "cancelled"),
  );
  assert.ok(stopped.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  assert.ok(trace(agentDir).some((line) => line.includes('"outcome":"cancelled"')));
  await create("late");
  await t.waitFor(() => assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2), {
    timeout: 8000,
  });
  await send({ type: "stop", commandId: "stop-late", taskId: "late" });
  const late = await wait("stopped", "late");
  assert.ok(trace(agentDir).includes("late"));
  assert.equal(
    late.entries.some((e) => e.kind === "message" && e.text === "late"),
    false,
  );
  await create("hang");
  await t.waitFor(() => assert.ok(trace(agentDir).some((l) => l.startsWith("child "))), {
    timeout: 8000,
  });
  const pid = Number(
    trace(agentDir)
      .find((l) => l.startsWith("child "))
      ?.slice(6),
  );
  assert.ok(pid > 1);
  await send({ type: "stop", commandId: "stop-hang", taskId: "hang" });
  await wait("stopped", "hang");
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }), {
    timeout: 5000,
  });
});
test("same, aliased and nested folders queue, unrelated roots can run to the cap", async (t) => {
  const { send, trust, create, root, projectDir, conversation, wait } = await fixture(
    t,
    { turns: Array.from({ length: 6 }, () => [{ op: "permission" }]) },
    2,
  );
  const nested = join(projectDir, "sub"),
    alias = join(root, "alias"),
    other = join(root, "other"),
    third = join(root, "third");
  for (const p of [nested, other, third]) mkdirSync(p);
  symlinkSync(projectDir, alias, process.platform === "win32" ? "junction" : "dir");
  for (const p of [projectDir, nested, other, third]) await trust(p);
  await create();
  await wait("awaiting_approval");
  await create("nested", nested);
  await create("alias", alias);
  await create("other", other);
  await create("third", third);
  await wait("awaiting_approval", "other");
  for (const id of ["nested", "alias", "third"])
    assert.equal((await conversation(id)).task.state, "queued");
  await send({ type: "stop", commandId: "skip-alias", taskId: "alias" });
  await send({ type: "stop", commandId: "stop", taskId: "t" });
  await wait("awaiting_approval", "nested");
  assert.equal((await conversation("third")).task.state, "queued");
  await send({ type: "stop", commandId: "stop-other", taskId: "other" });
  await wait("awaiting_approval", "third");
});
test("stop between commit and spawning the child", async (t) => {
  const { create, trust, send, wait, agentDir } = await fixture(t, { turns: [[{ op: "hang" }]] });
  await trust();
  await create();
  await send({ type: "stop", taskId: "t", commandId: "stop" });
  await wait("stopped");
  assert.deepEqual(trace(agentDir), []);
});
test("abrupt engine crash leaves no automatic work on reopen and closes pending cards", async (t) => {
  let close = async () => {};
  const root = temporary(t, () => close());
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./crash.ts", import.meta.url)), root, gitPath],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 73, result.stderr);
  const { send, wait, agentDir, engine } = await fixture(
    t,
    { turns: [[], [{ op: "text", text: "resumed" }]] },
    3,
    root,
  );
  close = () => engine.close();
  const original = await wait("interrupted");
  assert.ok(
    original.entries.some((e) => e.kind === "approval" && e.approval.status === "cancelled"),
  );
  assert.ok(original.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
  await send({ type: "continue", commandId: "resume", taskId: "t" });
  const next = await wait("completed");
  assert.equal(next.task.sessionId, original.task.sessionId);
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2);
});

test("a partial undo blocks work across restarts until an explicit recovery updates both SQLite and disk", async (t) => {
  const open = Snapshots.open.bind(Snapshots);
  let fault = true;
  t.mock.method(Snapshots, "open", (options: SnapshotOptions) =>
    open({
      ...options,
      afterFile: () => {
        if (fault) {
          fault = false;
          throw new Error("simulated power loss");
        }
      },
    }),
  );
  const { trust, create, wait, send, projectDir, reopen } = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a", text: "A" },
        { op: "write", name: "b", text: "B" },
      ],
    ],
  });
  writeFileSync(join(projectDir, "a"), "a");
  writeFileSync(join(projectDir, "b"), "b");
  await trust();
  await create();
  const result = await wait("completed");
  const identity = { taskId: "t", turnId: result.task.turnId };
  const failed = await send({ type: "undo", commandId: "undo", ...identity });
  assert.ok(failed.type === "receipt" && failed.status === "failed");
  await reopen();
  const blocked = await send({ type: "project", projectDir });
  assert.ok(blocked.type === "project" && blocked.recoveryPending);
  await assert.rejects(create("x"), /recovery_pending/);
  const recovered = await send({
    type: "recover",
    projectDir,
    commandId: "recover",
    direction: "finish",
  });
  assert.ok(recovered.type === "receipt" && recovered.status === "done");
  assert.equal(readFileSync(join(projectDir, "a"), "utf8"), "a");
  assert.equal(readFileSync(join(projectDir, "b"), "utf8"), "b");
  assert.equal((await wait("completed")).turns[0]?.undone, true);
  await send({ type: "redo", ...identity, commandId: "redo" });
  assert.equal(readFileSync(join(projectDir, "a"), "utf8"), "A");
  assert.equal(readFileSync(join(projectDir, "b"), "utf8"), "B");
});

test("after undo, the next message uses an advertised cursor from the retained turn", async (t) => {
  const { send, trust, create, wait, agentDir } = await fixture(t, {
    turns: [
      [{ op: "text", text: "one" }, { op: "cursor" }],
      [{ op: "write", name: "second", text: "two" }],
      [{ op: "text", text: "three" }],
    ],
  });
  await trust();
  await create();
  const first = await wait("completed");
  await send({ type: "send", commandId: "second", taskId: "t", text: "第二轮" });
  const second = await wait("completed");
  await send({ type: "undo", commandId: "undo", taskId: "t", turnId: second.task.turnId });
  await send({ type: "send", commandId: "third", taskId: "t", text: "第三轮" });
  const third = await wait("completed");
  assert.notEqual(third.task.sessionId, first.task.sessionId);
  assert.ok(trace(agentDir).includes(`fork ${first.task.sessionId}`));
});

test("interruption while waiting for an answer cancels the question and does not auto-start queued tasks", async (t) => {
  const { trust, create, wait, reopen, agentDir } = await fixture(t, {
    turns: [[{ op: "question" }]],
  });
  await trust();
  await create();
  await wait("awaiting_answer");
  await create("queued");
  await reopen();
  const interrupted = await wait("interrupted");
  assert.ok(
    interrupted.entries.some((e) => e.kind === "question" && e.question.status === "cancelled"),
  );
  await wait("interrupted", "queued");
  assert.equal(trace(agentDir).filter((line) => line === "prompt").length, 1);
});

test("the port reports agent status, models, login, logout and unknown quota without creating a session", async (t) => {
  const { trust, send, projectDir, agentDir } = await fixture(t, { turns: [], noQuotaData: true });
  const base = { projectDir, agentId: "test" };
  const current = async () => {
    const result = await send({ type: "agents" });
    assert.ok(result.type === "agents");
    return result.agents[0];
  };
  assert.equal((await current())?.status.installed, null);
  assert.deepEqual(trace(agentDir), []);
  await trust();
  await send({ type: "inspect", commandId: "status", ...base });
  assert.equal((await current())?.status.models[0]?.name, "测试");
  await send({ type: "logout", commandId: "logout", ...base });
  assert.equal((await current())?.status.login, "unauthenticated");
  await send({ type: "login", commandId: "login", methodId: "browser", ...base });
  assert.equal((await current())?.status.login, "authenticated");
  await send({ type: "refresh_quota", commandId: "quota", ...base });
  assert.equal((await current())?.quota.kind, "unknown");
  assert.ok(!trace(agentDir).some((line) => line.startsWith("new ")));
});

test("a hung initialization is stoppable and the same JSON command stays idempotent after reopen", async (t) => {
  const { trust, send, projectDir, agentDir, reopen, wait } = await fixture(t, {
    turns: [],
    hangOnInit: true,
  });
  await trust();
  const command = {
    type: "create",
    commandId: "create",
    taskId: "t",
    agentId: "test",
    projectDir,
    text: "开始",
    modelId: undefined,
  } as const;
  await send(command);
  await t.waitFor(() => assert.ok(trace(agentDir).some((l) => l.startsWith("start "))), {
    timeout: 8000,
  });
  await send({ type: "stop", taskId: "t", commandId: "stop" });
  await wait("stopped");
  await reopen();
  await send(command);
  assert.equal(trace(agentDir).filter((l) => l.startsWith("start ")).length, 1);
});

test("rejected permission cannot write and undo without a cursor rebuilds only retained messages", async (t) => {
  const { trust, send, create, wait, agentDir, projectDir } = await fixture(t, {
    turns: [
      [{ op: "permission" }, { op: "write", name: "protected", text: "wrong" }],
      [{ op: "text", text: "discard me" }],
      [{ op: "echo" }],
    ],
  });
  writeFileSync(join(projectDir, "protected"), "safe");
  await trust();
  await create();
  const pending = (await wait("awaiting_approval")).entries.find((e) => e.kind === "approval");
  assert.ok(pending);
  await send({
    type: "approve",
    taskId: "t",
    commandId: "deny",
    requestId: pending.approval.requestId,
    optionId: "deny",
  });
  await wait("completed");
  assert.equal(readFileSync(join(projectDir, "protected"), "utf8"), "safe");
  await send({ type: "send", commandId: "second", taskId: "t", text: "undo this" });
  const second = await wait("completed");
  await send({ type: "undo", commandId: "back", taskId: "t", turnId: second.task.turnId });
  await send({ type: "send", commandId: "third", taskId: "t", text: "next" });
  const next = await wait("completed");
  const echo = next.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(echo?.kind === "message");
  assert.match(echo.text, /开始/);
  assert.match(echo.text, /next/);
  assert.doesNotMatch(echo.text, /discard me|undo this/);
  assert.equal(trace(agentDir).filter((line) => line.startsWith("new ")).length, 2);
});
