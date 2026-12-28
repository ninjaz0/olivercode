import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { EngineEvent } from "@olivercode/contracts";
import { testingAgent, trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const plan = (projectDir: string) =>
  ({
    type: "create",
    projectDir,
    taskId: "t",
    agentId: "test",
    commandId: "start",
    text: "给方案",
    mode: "plan",
    permission: "all",
    batchId: "many",
    scheduleId: "daily",
  }) as const;

test("plan blocks writes without exposing pending approvals, asks on reads, accepts once after restart", async (t) => {
  const text = "写方案".repeat(6000);
  const f = await fixture(
    t,
    {
      turns: [
        [
          { op: "permission", kind: "edit", keepGoing: true },
          { op: "permission", kind: "move", toolId: "move", noReject: true, keepGoing: true },
          {
            op: "permission",
            kind: "execute",
            input: { command: "echo change" },
            toolId: "command",
            keepGoing: true,
          },
          { op: "permission", kind: "read", toolId: "read" },
          { op: "markdown", text },
          { op: "exitPlan", text },
          { op: "write", name: "forbidden", text: "no" },
        ],
        [{ op: "write", name: "done", text: "ok" }],
      ],
    },
    1,
    undefined,
    { idleTimeoutMs: 60000 },
  );
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  await f.trust();
  await f.send(plan(f.projectDir));
  const pending = await f.wait("awaiting_approval");
  const approvals = pending.entries.flatMap((e) => (e.kind === "approval" ? [e.approval] : []));
  assert.deepEqual(
    approvals.map((a) => a.selected ?? a.status),
    ["deny", "cancelled", "deny", "pending"],
  );
  assert.ok(approvals.slice(0, 3).every((a) => a.automatic));
  assert.equal(approvals[3]?.toolKind, "read");
  assert.deepEqual(
    events.flatMap((e) =>
      e.type === "entry" && e.entry.kind === "approval" && e.entry.approval.status === "pending"
        ? [e.entry.approval.toolKind]
        : [],
    ),
    ["read"],
  );
  await f.send({
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: approvals[3]?.requestId ?? "",
    optionId: "allow:1",
  });
  const first = await f.wait("completed");
  assert.equal(first.task.batchId, "many");
  assert.equal(first.task.scheduleId, "daily");
  assert.equal(first.turns[0]?.mode, "plan");
  const proposal = first.entries.find((e) => e.entryId === first.task.planReady);
  assert.ok(proposal?.kind === "plan");
  assert.equal(proposal.markdown, text);
  assert.equal(first.entries.filter((e) => e.kind === "plan").length, 1);
  assert.equal(first.entries.filter((e) => e.kind === "approval").length, 4);
  assert.ok(!existsSync(join(f.projectDir, "forbidden")));
  assert.ok(trace(f.agentDir).some((l) => l.includes("keep-plan")));
  await f.reopen();
  const accept = {
    type: "accept_plan",
    taskId: "t",
    commandId: "go",
    entryId: proposal.entryId,
    permission: "ask",
  } as const;
  await Promise.all([f.send(accept), f.send(accept)]);
  await assert.rejects(f.send({ ...accept, commandId: "twice" }), /stale_plan/);
  const done = await f.wait("completed");
  assert.equal(done.task.sessionId, first.task.sessionId);
  assert.equal(done.task.planReady, undefined);
  assert.equal(done.task.permission, "ask");
  assert.ok(existsSync(join(f.projectDir, "done")));
  assert.deepEqual(
    done.turns.map((r) => r.mode),
    ["plan", "do"],
  );
  assert.deepEqual(
    trace(f.agentDir).filter((l) => l.startsWith("initial mode")),
    ["initial mode plan", "initial mode manual"],
  );
  await f.reopen();
  assert.deepEqual(await f.send(accept), {
    type: "receipt",
    commandId: "go",
    status: "done",
    taskId: "t",
  });
  assert.equal((await f.conversation()).turns.length, 2);
});

test("only the last answer is the fallback plan and a separate acceptance clears the waiting card without changing the source conversation", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "text", text: "旧建议", messageId: "earlier" },
        { op: "text", text: "先读" },
        { op: "text", text: "再改" },
      ],
      [{ op: "echo" }],
    ],
  });
  await f.trust();
  await f.send(plan(f.projectDir));
  const source = await f.wait("completed");
  const proposal = source.entries.find((e) => e.entryId === source.task.planReady);
  assert.ok(proposal?.kind === "plan");
  assert.equal(proposal.markdown, "先读再改");
  const accept = {
    type: "accept_plan",
    taskId: "t",
    commandId: "go",
    entryId: proposal.entryId,
    newTaskId: "new",
  } as const;
  const res = await f.send(accept);
  assert.ok(res.type === "receipt" && res.taskId === "new");
  const next = await f.wait("completed", "new");
  assert.equal(next.task.permission, "ask");
  assert.equal(next.task.forkedFrom, "t");
  assert.notEqual(next.task.sessionId, source.task.sessionId);
  assert.ok(
    next.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text.includes("先读再改"),
    ),
  );
  assert.ok(source.task.unread && source.task.sidebarRevision !== undefined);
  await assert.rejects(
    f.send({
      type: "mark_read",
      taskId: "t",
      commandId: "other-window",
      unread: true,
      expectedRevision: source.task.sidebarRevision,
    }),
    /changed/,
  );
  delete source.task.planReady;
  source.task.unread = false;
  source.task.sidebarRevision += 1;
  assert.deepEqual(await f.conversation(), source);
  await f.reopen();
  assert.deepEqual(await f.conversation(), source);
  await assert.rejects(f.send({ ...accept, commandId: "again", newTaskId: "again" }), /stale_plan/);
  await assert.rejects(
    f.send({
      type: "dismiss_plan",
      taskId: "t",
      commandId: "dismiss",
      entryId: proposal.entryId,
    }),
    /stale_plan/,
  );
  assert.equal((await f.conversation()).task.planReady, undefined);
});

test("unsupported, ignored and drifting modes cannot silently proceed", async (t) => {
  const no = await fixture(t, { turns: [], noModes: true });
  await no.trust();
  await assert.rejects(no.send(plan(no.projectDir)), /unsupported/);
  assert.deepEqual(trace(no.agentDir), []);
  const ignore = await fixture(t, {
    turns: [[{ op: "text", text: "不该出现" }]],
    ignoreMode: true,
  });
  await ignore.trust();
  await ignore.send(plan(ignore.projectDir));
  assert.equal((await ignore.wait("failed")).task.reason, "unsupported");
  assert.ok(!trace(ignore.agentDir).includes("prompt"));
  const drift = await fixture(t, {
    turns: [[{ op: "markdown", text: "草稿" }, { op: "modeDrift" }, { op: "hang" }]],
  });
  await drift.trust();
  await drift.send(plan(drift.projectDir));
  assert.equal((await drift.wait("failed")).task.planReady, undefined);
});

test("quota, failure and stop do not produce a ready plan; a retry cannot leave plan mode", async (t) => {
  const f = await fixture(t, {
    turns: [
      [{ op: "markdown", text: "草稿" }, { op: "limit" }],
      [{ op: "text", text: "草稿" }, { op: "crash" }],
      [{ op: "text", text: "草稿" }, { op: "question" }],
      [{ op: "markdown", text: "最终方案" }],
      [{ op: "text", text: "新消息" }],
    ],
  });
  await f.trust();
  await f.send(plan(f.projectDir));
  for (const state of ["quota_exhausted", "failed", "awaiting_answer"] as const) {
    assert.equal((await f.wait(state)).task.planReady, undefined);
    if (state === "awaiting_answer") {
      await f.send({ type: "stop", taskId: "t", commandId: "stop" });
      assert.equal((await f.wait("stopped")).task.planReady, undefined);
    }
    await f.send({ type: "continue", taskId: "t", commandId: state });
  }
  const ready = await f.wait("completed");
  assert.ok(ready.task.planReady);
  assert.ok(ready.turns.every((r) => r.mode === "plan"));
  await f.send({ type: "send", taskId: "t", commandId: "next", text: "另外做" });
  assert.equal((await f.wait("completed")).task.planReady, undefined);
});

test("v5 tasks lose raw mode switches but keep unrelated options, commands and their session", async (t) => {
  const f = await fixture(t, { turns: [[], []] });
  await f.trust();
  await f.create();
  const original = await f.wait("completed");
  await f.engine.close();
  const db = new DatabaseSync(join(f.root, "data", "engine.sqlite"));
  try {
    db.exec(`
      UPDATE records SET body=json_remove(json_set(body,
        '$.settings.mode', 'plan', '$.settings.flag', json('true'),
        '$.commands', json('[{"name":"goal","description":""},{"name":"/PLAN","description":""},{"name":"compact","description":"压缩"}]')
      ), '$.workspace') WHERE bucket='tasks';
      UPDATE records SET body=json_remove(body, '$.turn.mode') WHERE bucket='turns';
      UPDATE records SET body=json_remove(body, '$.status.capabilities.plan', '$.status.capabilities.readOnly') WHERE bucket='agents';
    `);
  } finally {
    db.close();
  }
  await f.reopen();
  const old = await f.conversation();
  assert.deepEqual(old.task.settings, { flag: true });
  assert.deepEqual(
    old.task.commands.map((c) => c.name),
    ["compact"],
  );
  assert.deepEqual(old.task.workspace, { kind: "folder" });
  assert.equal(old.turns[0]?.mode, "do");
  await f.send({ type: "send", commandId: "next", taskId: "t", text: "照常工作" });
  assert.equal((await f.wait("completed")).task.sessionId, original.task.sessionId);
  assert.deepEqual(
    trace(f.agentDir).filter((l) => l.startsWith("initial mode")),
    ["initial mode manual", "initial mode manual"],
  );
});

test("an incorrect mode after resume, fork, side creation or plan acceptance never sends a prompt", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "text", text: "原文" }, { op: "cursor" }]] });
  await f.trust();
  await f.create();
  const source = await f.wait("completed");
  await f.send({ type: "branch", commandId: "copy", taskId: "t", newTaskId: "b" });
  testingAgent(f.agentDir, { turns: [], ignoreMode: true });
  await f.send({ type: "send", commandId: "fork", taskId: "b", text: "新方向", mode: "plan" });
  assert.equal((await f.wait("failed", "b")).task.reason, "unsupported");
  await f.send({ type: "ask_side", taskId: "t", newTaskId: "s", commandId: "ask", text: "旁问" });
  assert.equal((await f.wait("failed", "s")).task.reason, "unsupported");
  await f.send({ type: "send", commandId: "resume", taskId: "t", text: "先规划", mode: "plan" });
  assert.equal((await f.wait("failed")).task.reason, "unsupported");
  const log = trace(f.agentDir);
  assert.ok(log.includes(`fork ${source.task.sessionId}`));
  assert.ok(log.includes(`resume ${source.task.sessionId}`));
  assert.equal(log.filter((l) => l === "prompt").length, 1);

  const g = await fixture(t, { turns: [[{ op: "exitPlan", text: "原方案" }]] });
  await g.trust();
  await g.send(plan(g.projectDir));
  const { planReady } = (await g.wait("completed")).task;
  assert.ok(planReady);
  testingAgent(g.agentDir, { turns: [], ignoreMode: true });
  await g.send({ type: "accept_plan", commandId: "accept", taskId: "t", entryId: planReady });
  assert.equal((await g.wait("failed")).task.reason, "unsupported_config");
  assert.equal(trace(g.agentDir).filter((l) => l === "prompt").length, 1);
});

for (const type of ["clear_context", "switch_agent", "rewind"] as const)
  test(`${type} invalidates a ready plan across restarts`, async (t) => {
    const f = await fixture(t, { turns: [[{ op: "exitPlan", text: "待核对方案" }]] });
    await f.trust();
    await f.send(plan(f.projectDir));
    const ready = await f.wait("completed");
    const entryId = ready.task.planReady;
    const start = ready.entries.find((e) => e.kind === "message" && e.role === "user");
    assert.ok(entryId && start);
    const c = { taskId: "t", commandId: "reset" };
    if (type === "rewind") await f.send({ ...c, type, entryId: start.entryId, files: false });
    else if (type === "switch_agent") await f.send({ ...c, type, agentId: "test" });
    else await f.send({ ...c, type });
    await f.reopen();
    assert.equal((await f.conversation()).task.planReady, undefined);
    await assert.rejects(
      f.send({ type: "accept_plan", taskId: "t", entryId, commandId: "accept" }),
      /stale_plan/,
    );
    assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
  });

test("unexpected file changes during planning fail the turn and leave a reversible delta", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "question" }, { op: "exitPlan", text: "已写方案" }]],
  });
  await f.trust();
  await f.send(plan(f.projectDir));
  const pending = await f.wait("awaiting_answer");
  const question = pending.entries.find((e) => e.kind === "question");
  assert.ok(question?.kind === "question");
  writeFileSync(join(f.projectDir, "unexpected"), "意外修改");
  await f.send({
    type: "answer",
    taskId: "t",
    commandId: "answer",
    requestId: question.question.requestId,
    answer: { name: "继续" },
  });
  const result = await f.wait("failed");
  assert.equal(result.task.reason, "plan_changed_files");
  assert.equal(result.task.planReady, undefined);
  assert.equal(result.task.summary?.files, 1);
  await f.send({ type: "undo", taskId: "t", turnId: result.task.turnId, commandId: "undo" });
  assert.ok(!existsSync(join(f.projectDir, "unexpected")));
});
