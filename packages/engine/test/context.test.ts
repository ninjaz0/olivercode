import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { testingAgent, trace } from "@olivercode/testing-agent";
import { fixture, temporary } from "./fixture.ts";

test("switch stops first, bounds history and never passes a session, permission or hidden reasoning across adapters", async (t) => {
  const workspace = temporary(t);
  const { root } = workspace;
  const first = join(root, "a"),
    second = join(root, "b");
  const agents = new Map([
    [
      "test",
      testingAgent(first, {
        turns: [
          [
            { op: "plan" },
            { op: "write", name: "工作.md", text: "初稿" },
            {
              op: "tool",
              toolId: "test-command",
              status: "completed",
              input: { command: "pnpm test 临时参数" },
            },
            { op: "thought", text: "隐藏内容" },
            { op: "text", text: `${"字".repeat(20000)}最新记录` },
            { op: "question" },
          ],
        ],
      }),
    ],
    [
      "other",
      testingAgent(second, {
        agentId: "other",
        compact: true,
        turns: [
          [{ op: "echo" }],
          [{ op: "permission" }, { op: "write", name: "compact.md", text: "保留" }],
          [{ op: "echo" }],
        ],
      }),
    ],
  ]);
  const { send, trust, wait, conversation, reopen, projectDir } = await fixture(
    t,
    { turns: [] },
    3,
    workspace,
    { agents },
  );
  await trust();
  await send({
    type: "create",
    commandId: "c",
    projectDir,
    agentId: "test",
    taskId: "t",
    permission: "all",
    text: "最初要求",
  });
  await wait("awaiting_answer");
  const switched = await send({
    type: "switch_agent",
    commandId: "sw",
    agentId: "other",
    taskId: "t",
  });
  assert.ok(switched.type === "receipt" && switched.status === "done");
  const saved = await conversation();
  assert.equal(saved.task.state, "stopped");
  assert.equal(saved.task.permission, "ask");
  assert.equal(saved.task.sessionId, undefined);
  const changed = saved.entries.at(-1);
  assert.ok(
    changed?.kind === "divider" && changed.divider === "agent_changed" && changed.permissionReset,
  );
  await reopen();
  assert.deepEqual((await conversation()).entries.at(-1), changed);
  await send({ type: "send", taskId: "t", text: "新任务", commandId: "n" });
  const result = await wait("completed");
  const echo = result.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(echo?.kind === "message" && echo.text.length < 12050);
  for (const expected of ["历史记录", "最初要求", "工作.md", "核对文件", "最新记录", "新任务"])
    assert.ok(echo.text.includes(expected));
  assert.ok(!echo.text.includes("隐藏内容"));
  assert.ok(echo.text.includes("pnpm completed"));
  assert.ok(!echo.text.includes("临时参数"));
  assert.equal(
    trace(second).some((l) => l.startsWith("resume ")),
    false,
  );
  const compact = await send({ type: "compact", taskId: "t", commandId: "compact" });
  assert.ok(compact.type === "receipt" && compact.status === "accepted");
  const pending = await wait("awaiting_approval");
  const req = pending.entries.find((e) => e.kind === "approval");
  assert.ok(req?.kind === "approval");
  await send({
    type: "approve",
    requestId: req.approval.requestId,
    commandId: "permit",
    taskId: "t",
    optionId: "allow:1",
  });
  const compressed = await wait("completed");
  assert.equal(compressed.task.summary?.files, 1);
  const divider = compressed.entries.at(-1);
  assert.ok(divider?.kind === "divider" && divider.divider === "context_compacted");
  const repeated = await send({ type: "compact", taskId: "t", commandId: "compact" });
  assert.ok(repeated.type === "receipt" && repeated.status === "done");
  assert.ok(trace(second).includes(`compact ${result.task.sessionId}`));
  await send({ type: "clear_context", taskId: "t", commandId: "clear" });
  await send({ type: "send", taskId: "t", text: "清空后", commandId: "next" });
  const fresh = await wait("completed");
  const answer = fresh.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(answer?.kind === "message" && answer.text === "清空后");
  assert.notEqual(fresh.task.sessionId, result.task.sessionId);
});
test("an unsupported adapter cannot be asked to compact", async (t) => {
  const { trust, create, send, wait, agentDir } = await fixture(t, { turns: [[]] });
  await trust();
  await create();
  await wait("completed");
  await assert.rejects(send({ type: "compact", taskId: "t", commandId: "co" }), /unsupported/);
  assert.ok(!trace(agentDir).some((l) => l.startsWith("compact ")));
});

test("shared fixture closes the latest engine before deleting its directory", async (t) => {
  const workspace = temporary(t);
  let check = async () => {};
  workspace.cleanup.defer(() => check());
  const f = await fixture(t, { turns: [] }, 3, workspace);
  await f.reopen();
  check = async () => {
    assert.ok(existsSync(workspace.root));
    await assert.rejects(f.send({ type: "tasks" }), /engine_closed/);
  };
  await workspace.cleanup.disposeAsync();
  assert.equal(existsSync(workspace.root), false);
});
