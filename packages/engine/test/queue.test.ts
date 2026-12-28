import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { waitFor } from "../../testing-agent/test/wait.ts";
import { fixture } from "./fixture.ts";

const message = {
  type: "enqueue",
  commandId: "e",
  taskId: "t",
  queueId: "q",
  text: "排队",
  when: "next_step",
} as const;
const stop = { type: "stop", taskId: "t", commandId: "stop" } as const;
test("next_step waits for the tool, now steers first, and duplicate commands cannot steer twice", async (t) => {
  const { trust, create, send, wait, agentDir, conversation } = await fixture(t, {
    turns: [[{ op: "permission" }, { op: "tool", status: "completed" }, { op: "late" }]],
  });
  await trust();
  await create();
  const first = await wait("awaiting_approval");
  await Promise.all([send(message), send(message)]);
  await send({ type: "edit_queued", taskId: "t", queueId: "q", commandId: "edit", text: "下一步" });
  await send({ ...message, commandId: "now", queueId: "q2", when: "now", text: "马上" });
  assert.equal((await conversation()).task.state, "awaiting_approval");
  assert.ok(!trace(agentDir).includes("steer 马上"));
  assert.ok(!trace(agentDir).includes("steer 下一步"));
  const approval = first.entries.find((e) => e.kind === "approval");
  assert.ok(approval?.kind === "approval");
  await send({
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: approval.approval.requestId,
    optionId: "allow:1",
  });
  await waitFor(t, () => assert.ok(trace(agentDir).includes("steer 马上")));
  await waitFor(t, async () => assert.equal((await conversation()).queue.length, 0));
  assert.deepEqual(
    trace(agentDir).filter((l) => l.startsWith("steer ")),
    ["steer 马上", "steer 下一步"],
  );
  await send(stop);
});
for (const when of ["now", "next_step"] as const)
  test(`without steering ${when} delivers one new turn`, async (t) => {
    const { trust, create, send, wait, agentDir, conversation } = await fixture(t, {
      noSteer: true,
      turns: [[{ op: "permission" }], [{ op: "echo" }]],
    });
    await trust();
    await create();
    const first = await wait("awaiting_approval");
    await send({ ...message, when });
    {
      assert.equal((await conversation()).task.state, "awaiting_approval");
      const approval = first.entries.find((e) => e.kind === "approval");
      assert.ok(approval?.kind === "approval");
      await send({
        type: "approve",
        commandId: "yes",
        taskId: "t",
        requestId: approval.approval.requestId,
        optionId: "allow:1",
      });
    }
    const result = await wait("completed");
    assert.equal(result.turns.length, 2);
    assert.equal(result.turns[0]?.state, when === "now" ? "stopped" : "completed");
    assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2);
    assert.equal(result.queue.length, 0);
    assert.ok(
      result.entries.some(
        (e) => e.kind === "message" && e.role === "assistant" && e.text === "排队",
      ),
    );
  });
for (const scenario of ["stop", "restart", "crash"] as const)
  test(`queued text stays paused after ${scenario} until explicitly sent`, async (t) => {
    const { trust, create, send, wait, agentDir, conversation, reopen } = await fixture(t, {
      turns: [[{ op: "permission" }, { op: "crash" }], [{ op: "echo" }]],
    });
    await trust();
    await create();
    const first = await wait("awaiting_approval");
    await send(message);
    if (scenario === "stop") await send(stop);
    if (scenario === "crash") {
      const approval = first.entries.find((e) => e.kind === "approval");
      assert.ok(approval?.kind === "approval");
      await send({
        type: "approve",
        commandId: "yes",
        taskId: "t",
        requestId: approval.approval.requestId,
        optionId: "allow:1",
      });
      await wait("failed");
    }
    await reopen();
    assert.equal((await conversation()).queue[0]?.paused, true);
    await send({ type: "edit_queued", commandId: "edit", taskId: "t", queueId: "q", text: "修改" });
    assert.equal((await conversation()).queue[0]?.paused, true);
    assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
    await send({ type: "send_queued", commandId: "resume", taskId: "t", queueId: "q" });
    assert.equal((await wait("completed")).queue.length, 0);
    assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2);
  });

test("explicit stop wins over a concurrent stop-and-send, no queued command escapes after restart", async (t) => {
  const { create, trust, send, wait, agentDir, reopen, conversation } = await fixture(t, {
    noSteer: true,
    turns: [[{ op: "permission" }], [{ op: "echo" }]],
  });
  await trust();
  await create();
  await wait("awaiting_approval");
  await Promise.all([send({ ...message, when: "now" }), send(stop)]);
  await wait("stopped");
  await reopen();
  assert.equal((await conversation()).queue[0]?.paused, true);
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
  await send({ type: "remove_queued", taskId: "t", queueId: "q", commandId: "remove" });
  assert.deepEqual((await conversation()).queue, []);
});

test("now before startup on an adapter without steering never emits the superseded prompt", async (t) => {
  const { trust, create, send, agentDir, conversation, wait } = await fixture(t, {
    noSteer: true,
    turns: [[{ op: "echo" }]],
  });
  await trust();
  await create();
  await send({ ...message, when: "now" });
  const result = await wait("completed");
  assert.equal((await conversation()).turns.length, 2);
  assert.equal(result.turns[0]?.state, "stopped");
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
  assert.ok(
    result.entries.some((e) => e.kind === "message" && e.role === "assistant" && e.text === "排队"),
  );
});

test("指定等下一轮时，即使转接器能插话也只新开一轮，过时的轮号拒绝", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "permission" }, { op: "tool", status: "completed" }], [{ op: "echo" }]],
  });
  await f.trust();
  await f.create();
  const first = await f.wait("awaiting_approval");
  await assert.rejects(f.send({ ...message, commandId: "old", targetTurnId: "old" }), /changed/);
  await f.send({ ...message, when: "next_turn", targetTurnId: first.task.turnId });
  const entry = first.entries.find((e) => e.kind === "approval");
  assert.ok(entry?.kind === "approval");
  await f.send({
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: entry.approval.requestId,
    optionId: "allow:1",
  });
  await t.waitFor(async () => assert.equal((await f.conversation()).turns.length, 2), {
    timeout: 30000,
  });
  const result = await f.wait("completed");
  assert.equal(result.turns[0]?.state, "completed");
  assert.ok(!trace(f.agentDir).some((l) => l.startsWith("steer ")));
});

test("可插话时明确打断仍先停止，随后只发一次", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "late" }], [{ op: "echo" }]] });
  await f.trust();
  await f.create();
  await waitFor(t, () => assert.ok(trace(f.agentDir).includes("prompt")));
  await f.send({ ...message, when: "interrupt" });
  const result = await f.wait("completed");
  assert.deepEqual(
    result.turns.map((turn) => turn.state),
    ["stopped", "completed"],
  );
  const lines = trace(f.agentDir);
  assert.ok(lines.includes("cancel"));
  assert.ok(!lines.some((line) => line.startsWith("steer ")));
  assert.equal(lines.filter((line) => line === "prompt").length, 2);
  assert.equal(result.queue.length, 0);
});

test("转接器已收到插话但回执不明确时暂停，重启后不重投", async (t) => {
  const f = await fixture(t, { uncertainSteer: true, turns: [[{ op: "late" }], [{ op: "echo" }]] });
  await f.trust();
  await f.create();
  await waitFor(t, () => assert.ok(trace(f.agentDir).includes("prompt")));
  await f.send({ ...message, when: "now" });
  await waitFor(t, () => assert.ok(trace(f.agentDir).includes("steer 排队")));
  await f.send({ ...message, commandId: "second", queueId: "next", when: "now", text: "不能越过" });
  await assert.rejects(
    f.send({ type: "send_queued", commandId: "skip", taskId: "t", queueId: "next" }),
    /queue_paused/,
  );
  await f.send(stop);
  await f.reopen();
  const { queue } = await f.conversation();
  assert.equal(queue[0]?.uncertain, true);
  assert.equal(queue[0]?.paused, true);
  assert.deepEqual(
    trace(f.agentDir).filter((line) => line.startsWith("steer ")),
    ["steer 排队"],
  );
  assert.equal(trace(f.agentDir).filter((line) => line === "prompt").length, 1);
});
