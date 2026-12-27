import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentFactory } from "@olivercode/agents";
import type { Command, EngineEvent } from "@olivercode/contracts";
import { type SnapshotOptions, Snapshots } from "@olivercode/snapshots";
import { testingAgent, trace } from "@olivercode/testing-agent";
import { pathKey } from "../src/paths.ts";
import { fixture, gitPath, temporary } from "./fixture.ts";
import { processState } from "./process-state.ts";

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
    assert.equal(result.task.reason, "agent_failed");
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
  await t.waitFor(() => assert.notEqual(processState(pid), "running"), { timeout: 5000 });
  t.diagnostic(`descendant after stop: ${processState(pid)}`);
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
function crashWorkspace(t: TestContext, stage: "backup" | "approval") {
  const workspace = temporary(t);
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./crash.ts", import.meta.url)), workspace.root, gitPath, stage],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, stage === "backup" ? 74 : 73, result.stderr);
  return workspace;
}
test("a crash while backing up clears the task flag on restart without claiming a backup", async (t) => {
  const workspace = crashWorkspace(t, "backup");
  const f = await fixture(t, { turns: [[]] }, 3, workspace);
  const interrupted = await f.wait("interrupted");
  assert.equal(interrupted.task.backingUp, undefined);
  assert.equal(interrupted.turns[0]?.before, undefined);
  assert.equal(interrupted.turns[0]?.backedUpAt, undefined);
  assert.deepEqual(trace(f.agentDir), []);
});
test("recovery of an older turn with no backup timestamp leaves it absent", async (t) => {
  const workspace = crashWorkspace(t, "approval");
  const db = new DatabaseSync(join(workspace.root, "data", "engine.sqlite"));
  try {
    db.exec("UPDATE records SET body=json_remove(body,'$.turn.backedUpAt') WHERE bucket='turns'");
  } finally {
    db.close();
  }
  const f = await fixture(t, { turns: [[]] }, 3, workspace);
  const interrupted = await f.wait("interrupted");
  assert.ok(interrupted.turns[0]?.before && interrupted.turns[0].after);
  assert.equal(interrupted.turns[0].backedUpAt, undefined);
  assert.equal(interrupted.task.pendingUnclear, undefined);
  assert.equal(interrupted.task.backingUp, undefined);
});
test("abrupt engine crash leaves no automatic work on reopen and closes pending cards", async (t) => {
  const workspace = crashWorkspace(t, "approval");
  const { root } = workspace;
  writeFileSync(join(root, "project", "manual"), "user");
  const { send, wait, agentDir } = await fixture(
    t,
    { turns: [[], [{ op: "text", text: "resumed" }]] },
    3,
    workspace,
  );
  const original = await wait("interrupted");
  const id = { taskId: "t", turnId: original.task.turnId };
  assert.equal(original.turns[0]?.mayIncludeUserChanges, true);
  assert.ok(original.turns[0]?.after);
  const history = await send({ type: "events", after: 0 });
  assert.ok(history.type === "events");
  const backup = history.events.find((e) => e.type === "turn" && e.turn.before && !e.turn.after);
  assert.ok(backup?.type === "turn" && backup.turn.backedUpAt);
  assert.equal(original.turns[0].backedUpAt, backup.turn.backedUpAt);
  assert.equal(original.task.pendingUnclear, undefined);
  assert.equal(original.task.backingUp, undefined);
  const preview = await send({ type: "undo_preview", ...id });
  assert.ok(preview.type === "undo_preview" && preview.requiresConfirmation);
  assert.deepEqual(
    preview.files.map((f) => f.path),
    ["agent", "manual"],
  );
  const denied = await send({ type: "undo", commandId: "unsafe", ...id });
  assert.ok(denied.type === "receipt" && denied.error === "mixed_changes_confirmation_required");
  const start = original.entries.find((e) => e.kind === "message" && e.role === "user");
  assert.ok(start);
  const unsafe = await send({
    type: "rewind",
    taskId: "t",
    commandId: "unsafe-rewind",
    entryId: start.entryId,
    files: true,
  });
  assert.ok(unsafe.type === "receipt" && unsafe.error === "mixed_changes_confirmation_required");
  assert.ok(existsSync(join(root, "project", "agent")));
  assert.ok(
    original.entries.some((e) => e.kind === "approval" && e.approval.status === "cancelled"),
  );
  assert.ok(original.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
  await send({ type: "continue", commandId: "resume", taskId: "t" });
  const next = await wait("completed");
  assert.equal(next.task.sessionId, original.task.sessionId);
  await send({
    type: "undo",
    ...id,
    commandId: "safe",
    confirmMixedChanges: true,
    paths: ["agent"],
  });
  assert.ok(!existsSync(join(root, "project", "agent")));
  assert.equal(readFileSync(join(root, "project", "manual"), "utf8"), "user");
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

test("a sleeping Linux descendant must fail the exit check, a zombie has already exited", () => {
  assert.equal(
    processState(process.pid, "linux", (id) => `${id} (name ) Z ) S 1 2`),
    "running",
  );
  assert.equal(
    processState(process.pid, "linux", (id) => `${id} (name ) S ) Z 1 2`),
    "zombie",
  );
  assert.equal(processState(process.pid, "darwin"), "running");
});

test("projectless account commands have clean private directories and a separate bounded queue", async (t) => {
  const workspace = temporary(t);
  const { root } = workspace;
  const dataDir = join(root, "data"),
    projectDir = join(root, "project");
  const factory = testingAgent(join(root, "probe-agent"), { turns: [[{ op: "permission" }]] });
  let live = 0,
    peak = 0;
  const probes: string[] = [];
  const errors: unknown[] = [];
  const wrapper: AgentFactory = (cwd, emit) => {
    let privateDir: boolean;
    try {
      const actual = realpathSync.native(cwd);
      privateDir = pathKey(actual) !== pathKey(realpathSync.native(projectDir));
      if (privateDir) {
        assert.deepEqual(readdirSync(actual), []);
        assert.equal(pathKey(dirname(actual)), pathKey(realpathSync.native(dataDir)));
        probes.push(actual);
        peak = Math.max(peak, ++live);
      }
    } catch (error) {
      errors.push(error);
      throw error;
    }
    const agent = factory(cwd, emit);
    if (privateDir) {
      const close = agent.close.bind(agent);
      agent.close = async () => {
        await close();
        live--;
      };
    }
    return agent;
  };
  const { send, trust, create, wait } = await fixture(t, { turns: [] }, 1, workspace, {
    probeConcurrency: 2,
    agents: new Map([["test", wrapper]]),
  });
  const results = await Promise.all([
    send({ type: "inspect", commandId: "i", agentId: "test" }),
    send({ type: "login", commandId: "l", agentId: "test", methodId: "browser" }),
    send({ type: "logout", commandId: "o", agentId: "test" }),
    send({ type: "refresh_quota", commandId: "q", agentId: "test" }),
  ]);
  const report = JSON.stringify(results, null, 2);
  if (errors.length) {
    t.diagnostic(report);
    throw errors[0];
  }
  assert.ok(
    results.every((r) => r.type === "receipt" && r.status === "done"),
    report,
  );
  assert.equal(peak, 2, report);
  assert.equal(live, 0, report);
  assert.equal(new Set(probes.map((p) => pathKey(p))).size, 4, report);
  assert.ok(!probes.some((p) => existsSync(p)), report);
  await trust();
  await create();
  await wait("awaiting_approval");
  for (const project of [undefined, projectDir]) {
    const result = await send({
      type: "inspect",
      commandId: `busy-${project}`,
      agentId: "test",
      projectDir: project,
    });
    if (errors.length) {
      t.diagnostic(JSON.stringify([...results, result], null, 2));
      throw errors[0];
    }
    assert.ok(result.type === "receipt" && result.status === "done", JSON.stringify(result));
  }
  await wait("awaiting_approval");
});

test("selective undo, manual changes, LIFO redo across restart and fresh continuation", async (t) => {
  const { trust, create, send, wait, projectDir, conversation, agentDir, reopen } = await fixture(
    t,
    {
      turns: [
        [
          { op: "write", name: "a", text: "A" },
          { op: "write", name: "b", text: "B" },
          { op: "text", text: "obsolete statement" },
        ],
        [{ op: "echo" }],
        [{ op: "echo" }],
      ],
    },
  );
  const a = join(projectDir, "a"),
    b = join(projectDir, "b");
  writeFileSync(a, "before");
  await trust();
  await create();
  const { task } = await wait("completed");
  const id = { taskId: "t", turnId: task.turnId };
  writeFileSync(b, "manual");
  const preview = await send({ type: "undo_preview", ...id });
  assert.ok(preview.type === "undo_preview" && !preview.requiresConfirmation);
  assert.deepEqual(
    preview.files.map((f) => [f.path, f.modified]),
    [
      ["a", false],
      ["b", true],
    ],
  );
  const undo = async (commandId: string, paths?: string[], overwrite?: string[]) =>
    send({ type: "undo", ...id, commandId, paths, overwrite });
  await undo("first", ["a"]);
  assert.equal(readFileSync(a, "utf8"), "before");
  assert.equal(readFileSync(b, "utf8"), "manual");
  const first = await conversation();
  assert.deepEqual(first.turns[0]?.undonePaths, ["a"]);
  assert.equal(first.task.sessionId, undefined);
  const repeated = await undo("repeated", ["a"]);
  assert.ok(repeated.type === "receipt" && repeated.error === "invalid_selection");
  const conflict = await undo("conflict");
  assert.ok(conflict.type === "receipt" && conflict.status === "conflict");
  await undo("remaining", undefined, ["b"]);
  assert.ok(!existsSync(b));
  assert.equal((await conversation()).turns[0]?.undone, true);
  await reopen();
  await send({ type: "redo", commandId: "redo1", ...id });
  assert.equal(readFileSync(b, "utf8"), "manual");
  assert.equal(readFileSync(a, "utf8"), "before");
  assert.equal((await conversation()).turns[0]?.canRedo, true);
  await send({ type: "redo", commandId: "redo2", ...id });
  assert.equal(readFileSync(a, "utf8"), "A");
  assert.equal((await conversation()).turns[0]?.canRedo, false);
  assert.equal((await conversation()).task.sessionId, task.sessionId);
  await undo("again", ["a"]);
  await send({ type: "send", commandId: "more", taskId: "t", text: "next" });
  const next = await wait("completed");
  assert.notEqual(next.task.sessionId, task.sessionId);
  const echo = next.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(
    echo?.kind === "message" &&
      echo.text.includes("部分撤回") &&
      !echo.text.includes("obsolete statement"),
  );
  await send({ type: "send", commandId: "last", taskId: "t", text: "last" });
  assert.equal((await wait("completed")).task.sessionId, next.task.sessionId);
  assert.ok(trace(agentDir).includes(`resume ${next.task.sessionId}`));
});

test("session config before and during prompt, attachments on all three messages, plan, usage and tool timing", async (t) => {
  const { send, trust, wait, projectDir, agentDir, reopen } = await fixture(t, {
    turns: [
      [
        { op: "plan" },
        { op: "tool", input: { command: "check" }, details: true },
        { op: "permission", title: "" },
        { op: "write", name: "a", text: "ok" },
        { op: "plan", done: true },
        { op: "usage" },
        { op: "config" },
      ],
      [],
    ],
  });
  await trust();
  const attachments = [
    { type: "file" as const, path: "路径 a.txt" },
    { type: "image" as const, data: "AQ==", mimeType: "image/png" },
  ];
  const taskId = "t";
  await send({
    type: "create",
    commandId: "c",
    taskId,
    projectDir,
    agentId: "test",
    settings: { effort: "high", permissions: "read" },
    text: "整理目录。先给计划",
    attachments,
  });
  const active = await wait("awaiting_approval");
  const approval = active.entries.find((e) => e.kind === "approval")?.approval;
  assert.equal(active.task.title, "整理目录");
  assert.ok(approval && approval.command === "check" && approval.toolKind === "execute");
  assert.equal(active.task.configOptions.find((o) => o.id === "permissions")?.currentValue, "read");
  const started = active.turns[0]?.steps?.[0];
  assert.ok(started?.status === "in_progress" && started.startedAt);
  assert.equal(started.endedAt, undefined);
  const invalid = await send({
    type: "set_config",
    commandId: "bad",
    taskId,
    settings: { permissions: "unrestricted" },
  });
  assert.ok(invalid.type === "receipt" && invalid.error === "unsupported_config");
  await send({ type: "set_config", commandId: "change", taskId, settings: { permissions: "ask" } });
  await send({ type: "steer", taskId, commandId: "steer", text: "再检查", attachments });
  await send({
    type: "approve",
    taskId,
    commandId: "yes",
    requestId: approval.requestId,
    optionId: "allow:1",
  });
  const done = await wait("completed");
  const turn = done.turns[0],
    tool = done.entries.find((e) => e.kind === "tool");
  assert.ok(
    tool?.startedAt &&
      tool.endedAt &&
      turn?.endedAt &&
      tool.startedAt >= turn.startedAt &&
      tool.endedAt >= tool.startedAt &&
      tool.endedAt <= turn.endedAt,
  );
  assert.equal(tool.command, "check");
  const completedStep = turn.steps?.[0];
  assert.ok(completedStep?.status === "completed" && completedStep.endedAt);
  assert.equal(completedStep.startedAt, started.startedAt);
  assert.ok(completedStep.endedAt >= started.startedAt && completedStep.endedAt <= turn.endedAt);
  const latestPlan = done.entries.find((e) => e.kind === "plan" && e.planId === "p");
  assert.ok(latestPlan?.kind === "plan");
  assert.deepEqual(latestPlan.steps, turn.steps);
  assert.equal(turn.usage?.cost?.currency, "USD");
  assert.ok(done.entries.some((e) => e.kind === "usage" && e.usage.used === 150));
  assert.ok(done.entries.some((e) => e.kind === "plan" && e.steps[0]?.priority === "high"));
  assert.ok(!done.task.configOptions.some((o) => o.id === "flag"));
  assert.equal(done.task.settings.permissions, "ask");
  const log = trace(agentDir);
  assert.ok(
    log.indexOf("initial effort high") >= 0 &&
      log.indexOf("initial effort high") < log.indexOf("prompt"),
  );
  assert.ok(log.includes("config permissions ask"));
  await send({
    type: "set_config",
    commandId: "deferred",
    taskId,
    settings: { permissions: "read" },
  });
  await reopen();
  await send({
    type: "send",
    commandId: "s",
    taskId,
    text: "继续",
    attachments,
    settings: { effort: "low" },
  });
  const final = await wait("completed");
  assert.equal(final.task.settings.effort, "low");
  assert.equal(final.task.configOptions.find((o) => o.id === "permissions")?.currentValue, "read");
  assert.equal(
    final.entries.filter((e) => e.kind === "message" && e.attachments?.length === 2).length,
    3,
  );
  assert.equal(
    trace(agentDir).filter(
      (l) => l.includes('"type":"image"') && l.includes('"type":"resource_link"'),
    ).length,
    3,
  );
});

test("pin, title and read flags persist, deletion drops only exclusive snapshots and cannot replay the prompt", async (t) => {
  const { root, projectDir, trust, send, wait, create, reopen, conversation, agentDir } =
    await fixture(t, {
      turns: [[{ op: "write", name: "a", text: "A" }], [{ op: "write", name: "b", text: "B" }]],
    });
  await trust();
  await create();
  const first = await wait("completed");
  assert.ok(first.task.unread && !first.task.pinned);
  await send({ type: "rename", taskId: "t", commandId: "title", title: "自定义" });
  await send({ type: "pin", taskId: "t", commandId: "pin", pinned: true });
  await send({ type: "mark_read", taskId: "t", commandId: "read", unread: false });
  await reopen();
  const edited = await conversation();
  assert.ok(edited.task.pinned && !edited.task.unread && edited.task.title === "自定义");
  await send({ type: "mark_read", taskId: "t", commandId: "unread", unread: true });
  assert.equal((await conversation()).task.unread, true);
  await create("second");
  const second = await wait("completed", "second");
  const store = await Snapshots.open({
    dataDir: join(root, "data", "snapshots"),
    root: projectDir,
    gitPath,
  });
  const exclusive = first.turns[0]?.before,
    shared = first.turns[0]?.after;
  assert.ok(exclusive && shared && shared === second.turns[0]?.before);
  const result = await send({ type: "delete", taskId: "t", commandId: "delete" });
  assert.ok(result.type === "receipt" && result.status === "done");
  assert.equal(readFileSync(join(projectDir, "a"), "utf8"), "A");
  assert.equal(readFileSync(join(projectDir, "b"), "utf8"), "B");
  await assert.rejects(store.get(exclusive), { code: "ENOENT" });
  assert.equal((await store.get(shared)).files.length, 1);
  await reopen();
  await create();
  await assert.rejects(conversation(), /not_found/);
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2);
  const old = await send({ type: "events", after: 0 });
  assert.ok(old.type === "events" && old.resetRequired);
  const recent = await send({ type: "events", after: old.latestSeq - 3 });
  assert.ok(
    recent.type === "events" &&
      recent.events.some((e) => e.type === "task_deleted" && e.taskId === "t"),
  );
  const changes = await send({ type: "changes", taskId: "second", turnId: second.task.turnId });
  assert.ok(changes.type === "changes" && changes.changes[0]?.path === "b");
});

test("bounded event history signals reload and retention preserves a live redo backup", async (t) => {
  const { trust, create, send, wait, projectDir, reopen } = await fixture(
    t,
    { turns: [[{ op: "write", name: "a", text: "generated" }]] },
    3,
    undefined,
    { eventLimit: 5, snapshotRetentionDays: 0 },
  );
  await trust();
  await create();
  const { task } = await wait("completed");
  const id = { taskId: "t", turnId: task.turnId };
  writeFileSync(join(projectDir, "a"), "manual");
  await send({ type: "undo", ...id, commandId: "u", overwrite: ["a"] });
  await reopen();
  const cleaned = await send({ type: "cleanup", commandId: "clean" });
  assert.ok(cleaned.type === "receipt" && cleaned.status === "done");
  const stale = await send({ type: "events", after: 0 });
  assert.ok(stale.type === "events" && stale.resetRequired && stale.latestSeq > 5);
  assert.deepEqual(stale.events, []);
  const recent = await send({ type: "events", after: stale.latestSeq - 5 });
  assert.ok(recent.type === "events" && !recent.resetRequired);
  assert.deepEqual(
    recent.events.map((e) => e.seq),
    [4, 3, 2, 1, 0].map((i) => stale.latestSeq - i),
  );
  await send({ type: "redo", ...id, commandId: "r" });
  assert.equal(readFileSync(join(projectDir, "a"), "utf8"), "manual");
});

test("stopping during the pre-turn scan cancels before any agent launch", async (t) => {
  const { engine, send, trust, create, wait, projectDir, agentDir } = await fixture(t, {
    turns: [[]],
  });
  await trust();
  for (let i = 0; i < 300; i++) writeFileSync(join(projectDir, `f${i}`), "body");
  let stopping: ReturnType<typeof send> | undefined;
  const off = engine.subscribe((e) => {
    if (
      e.type === "snapshot_progress" &&
      e.progress.phase === "before" &&
      !e.progress.done &&
      !stopping
    )
      stopping = send({ type: "stop", commandId: "stop", taskId: "t" });
  });
  await create();
  const stopped = await wait("stopped");
  off();
  assert.ok(stopping);
  await stopping;
  assert.equal(stopped.turns[0]?.before, undefined);
  assert.equal(stopped.turns[0]?.backedUpAt, undefined);
  assert.equal(stopped.task.backingUp, undefined);
  assert.deepEqual(trace(agentDir), []);
});

for (const idle of [undefined, 30000, 150]) {
  test(`idle timeout ${idle ?? "default"} controls process reuse and expiry`, async (t) => {
    const { trust, create, send, wait, agentDir, engine } = await fixture(
      t,
      { turns: [[{ op: "text", text: "first" }], [{ op: "text", text: "second" }]] },
      3,
      undefined,
      { idleTimeoutMs: idle },
    );
    await trust();
    await create();
    const first = await wait("completed");
    const starts = () =>
      trace(agentDir)
        .filter((l) => l.startsWith("start "))
        .map((l) => Number(l.slice(6)));
    const pid = starts()[0];
    assert.ok(pid && pid > 1);
    if (idle === 150)
      await t.waitFor(() => assert.notEqual(processState(pid), "running"), { timeout: 5000 });
    if (!idle) assert.notEqual(processState(pid), "running");
    await send({ type: "send", commandId: "next", taskId: "t", text: "next" });
    const second = await wait("completed");
    assert.equal(second.task.sessionId, first.task.sessionId);
    assert.equal(starts().length, idle === 30000 ? 1 : 2);
    assert.equal(
      trace(agentDir).filter((l) => l.startsWith("resume ")).length,
      idle === 30000 ? 0 : 1,
    );
    assert.ok(
      second.entries.some(
        (e) => e.turnId === second.task.turnId && e.kind === "message" && e.text === "second",
      ),
    );
    await engine.close();
    for (const child of starts()) assert.notEqual(processState(child), "running");
  });
}

test("continue after partial undo of an interrupted task never resubmits discarded instructions", async (t) => {
  const { send, trust, wait, projectDir } = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a", text: "A" },
        { op: "write", name: "b", text: "B" },
        { op: "permission" },
      ],
      [{ op: "echo" }],
    ],
  });
  await trust();
  await send({
    type: "create",
    commandId: "create",
    taskId: "t",
    projectDir,
    agentId: "test",
    text: "discarded request",
  });
  await wait("awaiting_approval");
  await send({ type: "stop", taskId: "t", commandId: "stop" });
  const { task } = await wait("stopped");
  await send({ type: "undo", paths: ["a"], taskId: "t", commandId: "undo", turnId: task.turnId });
  await send({ type: "continue", taskId: "t", commandId: "continue" });
  const result = await wait("completed");
  const echo = result.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(echo?.kind === "message");
  assert.doesNotMatch(echo.text, /discarded request/);
  assert.notEqual(result.task.sessionId, task.sessionId);
});

test("unsupported images fail the turn explicitly and never reach the prompt", async (t) => {
  const { trust, send, projectDir, agentDir, wait } = await fixture(t, { turns: [], basic: true });
  await trust();
  await send({
    type: "create",
    commandId: "c",
    agentId: "test",
    taskId: "t",
    projectDir,
    text: "test",
    attachments: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
  });
  const result = await wait("failed");
  assert.equal(result.task.reason, "unsupported_image");
  assert.ok(!trace(agentDir).includes("prompt"));
});

for (const change of ["removed", "renamed"] as const) {
  test(`delete succeeds after project is ${change} and cleanup reclaims private objects offline`, async (t) => {
    const { root, projectDir, trust, create, wait, send, reopen, conversation } = await fixture(t, {
      turns: [
        [{ op: "write", name: "user.txt", text: "first" }],
        [{ op: "write", name: "later.txt", text: "second" }],
      ],
    });
    writeFileSync(join(projectDir, "user.txt"), "exclusive original");
    await trust();
    await create();
    const first = await wait("completed");
    const before = first.turns[0]?.before,
      shared = first.turns[0]?.after;
    assert.ok(before && shared);
    await create("second");
    const other = await wait("completed", "second");
    assert.equal(other.turns[0]?.before, shared);
    const store = await Snapshots.open({
      root: projectDir,
      gitPath,
      dataDir: join(root, "data", "snapshots"),
    });
    const gitOptions = {
      cwd: store.directory,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        GIT_DIR: join(store.directory, "objects.git"),
        GIT_WORK_TREE: join(store.directory, "empty"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      },
    };
    const original = (await store.get(before)).files.find((f) => f.path === "user.txt");
    assert.ok(original);
    const inspectBlob = () =>
      spawnSync(gitPath, ["cat-file", "-e", original.oid], gitOptions).status;
    assert.equal(inspectBlob(), 0);
    const moved = join(root, "moved");
    if (change === "removed") rmSync(projectDir, { recursive: true });
    else renameSync(projectDir, moved);
    const del = { type: "delete", taskId: "t", commandId: "del" } as const;
    const done = await send(del);
    assert.ok(done.type === "receipt" && done.status === "done", JSON.stringify(done));
    await assert.rejects(conversation(), /not_found/);
    assert.equal((await store.get(before)).id, before, "defer removal until maintenance");
    if (change === "renamed") {
      await reopen();
      await assert.rejects(store.get(before), { code: "ENOENT" });
    } else {
      const failure = t.mock.method(Snapshots, "cleanupStored", async () => {
        throw new Error("locked snapshot");
      });
      const failed = await send({ type: "cleanup", commandId: "failed-cleanup" });
      assert.ok(failed.type === "receipt" && failed.status === "failed");
      failure.mock.restore();
    }
    const cleaned = await send({ type: "cleanup", commandId: "clean" });
    assert.ok(cleaned.type === "receipt" && cleaned.status === "done", JSON.stringify(cleaned));
    await assert.rejects(store.get(before), { code: "ENOENT" });
    assert.ok((await store.get(shared)).files.some((f) => f.path === "user.txt"));
    const refs = execFileSync(gitPath, ["for-each-ref", "--format=%(refname)"], {
      ...gitOptions,
      encoding: "utf8",
    });
    assert.ok(!refs.includes(before) && refs.includes(shared));
    assert.equal(inspectBlob(), 1, "exclusive blob should be gone after GC");
    assert.deepEqual(await send(del), done);
    assert.equal(existsSync(projectDir), false);
    if (change === "renamed") {
      assert.equal(readFileSync(join(moved, "user.txt"), "utf8"), "first");
      renameSync(moved, projectDir);
      const changes = await send({ type: "changes", taskId: "second", turnId: other.task.turnId });
      assert.ok(changes.type === "changes" && changes.changes[0]?.path === "later.txt");
    } else {
      await send({ type: "delete", taskId: "second", commandId: "delete-last" });
      mkdirSync(projectDir);
      writeFileSync(join(projectDir, "user.txt"), "replacement");
      await send({ type: "cleanup", commandId: "clean-last" });
      await assert.rejects(store.get(shared), { code: "ENOENT" });
      assert.equal(existsSync(join(store.directory, "latest")), false);
      assert.equal(readFileSync(join(projectDir, "user.txt"), "utf8"), "replacement");
    }
  });
}
