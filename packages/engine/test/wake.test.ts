import assert from "node:assert/strict";
import { test } from "node:test";
import type { EngineEvent } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

const later = {
  type: "set_box",
  taskId: "t",
  commandId: "later",
  box: "snoozed",
  wakeAt: Date.now() + 3600000,
  wakeOnQuota: true,
} as const;
for (const [op, state] of [
  ["permission", "awaiting_approval"],
  ["question", "awaiting_answer"],
  ["login", "login_required"],
  ["crash", "failed"],
] as const)
  test(`a snoozed task wakes on a new ${state} and drops both old reminders`, async (t) => {
    const f = await fixture(t, { turns: [[{ op: "question" }, { op }]] });
    await f.trust();
    await f.create();
    const first = await f.wait("awaiting_answer");
    const question = first.entries.find((e) => e.kind === "question");
    assert.ok(question?.kind === "question");
    await f.send(later);
    const events: EngineEvent[] = [];
    f.engine.subscribe((e) => events.push(e));
    await f.send({
      type: "answer",
      taskId: "t",
      commandId: "reply",
      requestId: question.question.requestId,
      answer: { name: "继续" },
    });
    const current = await f.wait(state);
    assert.equal(current.task.box, "active");
    assert.equal(current.task.wakeReason, state);
    assert.equal(current.task.wakeAt, undefined);
    assert.equal(current.task.wakeOnQuota, false);
    assert.equal(current.task.unread, true);
    await f.send({ ...later, commandId: "again" });
    await f.send({ type: "mark_read", taskId: "t", commandId: "read", unread: false });
    assert.equal((await f.conversation()).task.wakeReason, undefined);
    assert.equal((await f.conversation()).task.box, "snoozed");
    assert.ok(
      !events.some(
        (e) => e.type === "task" && e.task.state === "running" && e.task.box === "active",
      ),
    );
    await f.reopen();
    assert.equal((await f.conversation()).task.box, "snoozed");
  });

test("a user message wakes at queue time before the new turn can run", async (t) => {
  const f = await fixture(t, { turns: [[], [{ op: "question" }], []] });
  await f.trust();
  await f.create();
  await f.wait("completed");
  await f.send(later);
  await f.create("busy");
  await f.wait("awaiting_answer", "busy");
  const message = { type: "send", taskId: "t", commandId: "new", text: "继续" } as const;
  await f.send(message);
  const queued = await f.wait("queued");
  assert.equal(queued.task.box, "active");
  assert.equal(queued.task.wakeReason, "new_turn");
  await f.send({ ...later, commandId: "snooze-again" });
  await f.send(message);
  await f.send({ type: "stop", taskId: "busy", commandId: "stop" });
  const done = await f.wait("completed");
  assert.equal(done.task.box, "snoozed");
  assert.equal(done.task.wakeReason, undefined);
});
