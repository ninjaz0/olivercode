import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const branch = { type: "branch", taskId: "t", commandId: "branch", newTaskId: "b" } as const;
const follow = { type: "send", taskId: "b", commandId: "follow", text: "继续" } as const;

for (const refuseFork of [false, true])
  test(`branch is inert until send and uses only its saved anchor (refused=${refuseFork})`, async (t) => {
    const f = await fixture(t, {
      refuseFork,
      turns: [
        [{ op: "text", text: "早期回答" }, { op: "cursor" }],
        [{ op: "text", text: "后面的回答" }],
        [{ op: "echo" }],
      ],
    });
    await f.trust();
    await f.create();
    const first = await f.wait("completed");
    const entryId = first.entries.find(
      (e) => e.kind === "message" && e.role === "assistant",
    )?.entryId;
    assert.ok(entryId);
    await f.send({ type: "send", commandId: "later", taskId: "t", text: "后续" });
    const parent = await f.wait("completed");
    const log = trace(f.agentDir);
    const cmd = { ...branch, entryId };
    await Promise.all([f.send(cmd), f.send(cmd)]);
    const copy = await f.conversation("b");
    assert.deepEqual(await f.conversation(), parent);
    assert.deepEqual(trace(f.agentDir), log);
    assert.equal(copy.task.forkedFrom, "t");
    assert.equal(copy.task.sessionId, undefined);
    assert.deepEqual(
      copy.entries.map((e) => e.kind === "message" && e.text),
      ["开始", "早期回答"],
    );
    assert.ok(copy.entries.every((e) => !parent.entries.some((p) => p.entryId === e.entryId)));
    await f.reopen();
    assert.deepEqual(await f.send(cmd), {
      type: "receipt",
      commandId: "branch",
      status: "done",
      taskId: "b",
    });
    await f.send({ ...follow, mode: "plan" });
    const result = await f.wait("completed", "b");
    assert.ok(result.task.planReady);
    assert.equal(trace(f.agentDir).includes(`fork ${first.task.sessionId}`), !refuseFork);
    assert.equal(trace(f.agentDir).at(-1), "prompt");
    assert.ok(trace(f.agentDir).includes("initial mode plan"));
    const last = result.entries.findLast((e) => e.kind === "message");
    assert.ok(last?.kind === "message" && last.text.endsWith("继续"));
    assert.equal(last.text.includes("早期回答"), refuseFork);
    assert.ok(!last.text.includes("后面的回答"));
    assert.notEqual(result.task.sessionId, first.task.sessionId);
  });

test("a partial message cannot fork the rest, attachments and undo stay with the parent", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "folder.txt", text: "original" },
        { op: "thought", text: "不传递" },
        { op: "text", text: "选到这里" },
        { op: "text", text: "不要带上" },
        { op: "cursor" },
      ],
      [{ op: "echo" }],
    ],
  });
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    projectDir: f.projectDir,
    commandId: "start",
    agentId: "test",
    text: "开始",
    attachments: [{ type: "image", mimeType: "image/png", data: "AQ==" }],
  });
  const original = await f.wait("completed");
  await assert.rejects(f.send({ ...branch, entryId: "bad" }), /unknown_message/);
  const entryId = original.entries.find(
    (e) => e.kind === "message" && e.text === "选到这里",
  )?.entryId;
  assert.ok(entryId);
  await f.send({ ...branch, entryId });
  const copy = await f.conversation("b");
  assert.ok(copy.entries.every((e) => e.kind === "message" && !e.attachments));
  assert.ok(
    copy.turns.every((r) => !r.after && !r.before && !r.sessionId && !r.usage && !r.canRedo),
  );
  await f.send({ type: "delete", taskId: "t", commandId: "delete" });
  const text = "下一步".repeat(5500);
  await f.send({ ...follow, text });
  const answer = (await f.wait("completed", "b")).entries.at(-1);
  assert.ok(
    answer?.kind === "message" && answer.text.includes("历史记录") && answer.text.endsWith(text),
  );
  assert.ok(!answer.text.includes("不要带上") && !answer.text.includes("不传递"));
  assert.ok(!trace(f.agentDir).some((l) => l.startsWith("fork ")));
});
