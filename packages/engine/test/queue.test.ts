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
  await waitFor(t, () => assert.ok(trace(agentDir).includes("steer 马上")));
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
    if (when === "next_step") {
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
