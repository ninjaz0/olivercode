import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture as engineFixture } from "../../engine/test/fixture.ts";
import { protocol } from "../src/protocol.ts";
import { fixture } from "./fixture.ts";

test("真实引擎和假转接器：同意回包丢失、回答、翻页、改动、重启后查回执", async (t) => {
  const f = fixture(t);
  const host = await engineFixture(t, {
    turns: [
      [
        { op: "permission", kind: "edit", input: { path: "ok", content: "first" }, diffs: ["ok"] },
        { op: "question" },
        { op: "write", name: "ok", text: "first" },
        ...Array.from({ length: 75 }, (_, i) => ({
          op: "text" as const,
          text: `进度 ${i}`,
          messageId: `m${i}`,
        })),
        { op: "text", text: "已完成", messageId: "end" },
      ],
      [{ op: "echo" }],
    ],
  });
  const connect = () => protocol(f.devices, { ...f.backend, engine: host.engine });
  let handler = connect();
  const client = await f.pair(["progress", "details", "respond", "compose"], async (wire) => {
    const ctrl = new AbortController();
    try {
      return await handler(wire, ctrl);
    } finally {
      ctrl.abort();
    }
  });
  await host.trust();
  await host.create();
  await host.wait("awaiting_approval");
  const view = { type: "conversation", taskId: "t" } as const;
  const initial = await client.request(view);
  assert.equal(initial.type, "conversation");
  const card = initial.entries.find((e) => e.kind === "approval");
  assert.ok(card);
  assert.ok(card.options.some((o) => o.optionId === "allow:1"));
  const approve = {
    type: "approve",
    commandId: crypto.randomUUID(),
    taskId: "t",
    turnId: card.turnId,
    requestId: card.requestId,
    optionId: "allow:1",
  } as const;
  await client.request(approve);
  const getReceipt = { type: "receipt", commandId: approve.commandId } as const;
  await host.wait("awaiting_answer");
  const receipt = await client.request(getReceipt);
  assert.equal(receipt.type, "receipt");
  assert.equal(receipt.status, "done");
  const second = await client.request({ ...view, cursor: initial.cursor });
  assert.equal(second.type, "conversation");
  const question = second.entries.find((e) => e.kind === "question");
  assert.ok(question);
  assert.deepEqual(await client.request({ ...approve, commandId: crypto.randomUUID() }), {
    type: "error",
    code: "stale",
  });
  const answered = await client.request({
    type: "answer",
    commandId: crypto.randomUUID(),
    taskId: "t",
    turnId: question.turnId,
    requestId: question.requestId,
    answer: { name: "ok" },
  });
  assert.equal(answered.type, "receipt");
  assert.equal(answered.status, "done");
  await host.wait("completed");
  const latest = await client.request({ ...view, cursor: second.cursor });
  assert.equal(latest.type, "conversation");
  assert.ok(latest.entries.some((e) => e.kind === "message" && e.text === "已完成"));
  assert.ok(latest.older && latest.nextBefore);
  const previous = await client.request({ ...view, before: latest.nextBefore });
  assert.equal(previous.type, "conversation");
  assert.ok(previous.entries.some((e) => e.kind === "approval" && e.status === "answered"));
  const changes = await client.request({ type: "changes", taskId: "t" });
  assert.equal(changes.type, "changes");
  assert.ok(changes.changes.some((c) => c.path === "ok"));
  const diff = await client.request({ type: "diff", taskId: "t", path: "ok" });
  assert.equal(diff.type, "diff");
  assert.equal(diff.after, "first");
  await host.reopen();
  handler = connect();
  assert.deepEqual(await client.request(getReceipt), receipt);
  assert.deepEqual(await client.request(approve), receipt);
  const next = await client.request({
    type: "send",
    commandId: crypto.randomUUID(),
    taskId: "t",
    turnId: latest.task.turnId,
    text: "继续核对",
  });
  assert.equal(next.type, "receipt");
  assert.ok(next.status === "accepted" || next.status === "done");
  const done = await host.wait("completed");
  assert.ok(done.entries.some((e) => e.kind === "message" && e.text.includes("继续核对")));
  const created = await client.request({
    type: "create",
    commandId: crypto.randomUUID(),
    taskId: "t",
    turnId: done.task.turnId,
    text: "在同一项目里继续",
  });
  assert.equal(created.type, "receipt");
  assert.ok(created.taskId && created.taskId !== "t");
  const nextTask = (await host.conversation(created.taskId)).task;
  assert.equal(nextTask.projectDir, done.task.projectDir);
  assert.equal(nextTask.agentId, done.task.agentId);
  assert.equal(nextTask.permission, "ask");
});
