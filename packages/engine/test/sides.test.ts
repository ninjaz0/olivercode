import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const side = (newTaskId: string) =>
  ({
    type: "ask_side",
    commandId: `ask-${newTaskId}`,
    taskId: "t",
    newTaskId,
    text: "旁问专用词",
    quote: "选中的段落",
  }) as const;

test("two independent readers can run next to a blocked parent; the third waits only for a read slot", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [
        [{ op: "text", text: "正在编辑" }, { op: "thought", text: "私下推理" }, { op: "question" }],
        [{ op: "permission", kind: "edit", keepGoing: true }, { op: "question" }],
        [{ op: "question" }],
        [{ op: "echo" }],
        [{ op: "echo" }],
      ],
    },
    1,
  );
  await f.trust();
  await f.create();
  const parent = await f.wait("awaiting_answer");
  await Promise.all([f.send(side("a")), f.send(side("a"))]);
  const a = await f.wait("awaiting_answer", "a");
  assert.equal(a.task.sideOf, "t");
  assert.equal(a.task.unread, false);
  assert.equal(a.entries.find((e) => e.kind === "approval")?.approval.selected, "deny");
  assert.notEqual(a.task.sessionId, parent.task.sessionId);
  await f.send({ ...side("b"), modelId: "default" });
  const reader = await f.wait("awaiting_answer", "b");
  assert.equal(reader.task.modelId, "default");
  assert.equal((await f.conversation("t")).task.modelId, parent.task.modelId);
  await f.send(side("c"));
  assert.equal((await f.conversation("c")).task.state, "queued");
  assert.equal((await f.conversation("c")).task.waitingFor, undefined);
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 3);
  await f.send({ type: "stop", taskId: "a", commandId: "stop-a" });
  const first = await f.wait("completed", "c");
  const answer = first.entries.find((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(answer?.kind === "message");
  for (const part of ["历史记录", "正在编辑", "选中的段落", "旁问专用词"])
    assert.ok(answer.text.includes(part));
  assert.ok(!answer.text.includes("私下推理"));
  await f.send({ type: "send", commandId: "follow", taskId: "c", text: "接着问" });
  const second = await f.wait("completed", "c");
  assert.equal(second.task.sessionId, first.task.sessionId);
  assert.equal(second.task.unread, false);
  assert.ok(second.turns.every((r) => !r.before && !r.after && !r.backedUpAt));
  assert.equal(trace(f.agentDir).filter((l) => l === "initial mode read").length, 4);
  assert.deepEqual(await f.conversation(), parent);
  assert.deepEqual(await f.send({ type: "search", text: "旁问专用词" }), {
    type: "search",
    hits: [],
  });
  await assert.rejects(f.send({ ...side("more"), taskId: "c" }), /unsupported/);
  await assert.rejects(
    f.send({ type: "set_permission", commandId: "all", taskId: "c", permission: "all" }),
    /unsupported/,
  );
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
  await f.send({ type: "delete", taskId: "t", commandId: "del" });
  for (const id of ["t", "a", "b", "c"]) await assert.rejects(f.conversation(id), /not_found/);
  await f.reopen();
  assert.deepEqual(await f.send(side("c")), {
    type: "receipt",
    taskId: "c",
    commandId: "ask-c",
    status: "done",
  });
  assert.deepEqual(await f.send({ type: "tasks" }), { type: "tasks", tasks: [] });
});

test("archive follows the parent and preserves individually archived questions", async (t) => {
  const f = await fixture(t, { turns: [[], [], []] });
  await f.trust();
  await f.create();
  await f.wait("completed");
  for (const id of ["first", "second"]) {
    await f.send(side(id));
    await f.wait("completed", id);
  }
  const box = (taskId: string, box: "archived" | "active") =>
    f.send({ type: "set_box", taskId, box, commandId: box + taskId });
  await box("first", "archived");
  await box("t", "archived");
  assert.equal((await f.conversation("second")).task.box, "archived");
  await assert.rejects(f.send(side("other")), /archived/);
  await f.reopen();
  await box("t", "active");
  assert.equal((await f.conversation("first")).task.box, "archived");
  assert.equal((await f.conversation("second")).task.box, "active");
});

test("unknown read-only support fails before creating a side task", async (t) => {
  const f = await fixture(t, { turns: [[]], basic: true });
  await f.trust();
  await f.create();
  await f.wait("completed");
  await assert.rejects(f.send(side("side")), /unsupported/);
  await assert.rejects(f.conversation("side"), /not_found/);
});
