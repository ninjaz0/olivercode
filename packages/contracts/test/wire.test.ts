import assert from "node:assert/strict";
import { test } from "node:test";
import { Command, EngineEvent, Quota, Request } from "../src/index.ts";

test("rejects commands without identity and rejects client-supplied paths on undo", () => {
  assert.equal(Command.safeParse({ type: "stop", taskId: "task" }).success, false);
  assert.equal(
    Request.safeParse({
      type: "undo",
      commandId: "id",
      taskId: "task",
      turnId: "turn",
      path: "../x",
    }).success,
    false,
  );
  assert.equal(Quota.safeParse({ kind: "known", pools: [] }).success, false);
});
test("wire events preserve opaque options, even with an unfamiliar kind", () => {
  const event = {
    seq: 1,
    at: 123,
    type: "entry",
    entry: {
      entryId: "e",
      taskId: "t",
      turnId: "r",
      at: 123,
      kind: "approval",
      approval: {
        requestId: "q",
        title: "操作",
        paths: [],
        diffs: [],
        detailsMissing: true,
        rawInputTruncated: false,
        status: "pending",
        options: [{ optionId: "a/b", name: "一次", kind: "custom" }],
      },
    },
  };
  assert.deepEqual(EngineEvent.parse(JSON.parse(JSON.stringify(event))), event);
});
test("projectless account commands keep project creation strict and undo selection explicit", () => {
  for (const type of ["inspect", "logout", "refresh_quota"])
    assert.ok(Command.safeParse({ type, agentId: "a", commandId: "c" }).success);
  assert.equal(
    Command.safeParse({ type: "create", taskId: "t", agentId: "a", commandId: "c", text: "做" })
      .success,
    false,
  );
  const undo = {
    type: "undo",
    commandId: "u",
    taskId: "t",
    turnId: "r",
    confirmMixedChanges: true,
  };
  assert.equal(Command.safeParse({ ...undo, paths: [] }).success, false);
  assert.deepEqual(Command.parse({ ...undo, paths: ["中文 a"] }), { ...undo, paths: ["中文 a"] });
  assert.ok(Request.safeParse({ type: "undo_preview", taskId: "t", turnId: "r" }).success);
});
test("configuration and attachment inputs are JSON, not executable handles", () => {
  const send = {
    type: "send",
    commandId: "c",
    taskId: "t",
    text: "附件",
    settings: { mode: "ask", reasoning: true },
    attachments: [
      { type: "image", data: "YQ==", mimeType: "image/png" },
      { type: "file", path: "/tmp/example" },
    ],
  };
  assert.deepEqual(Command.parse(send), send);
  assert.equal(Command.safeParse({ ...send, settings: { x: 123 } }).success, false);
  assert.equal(
    Command.safeParse({
      ...send,
      attachments: [{ type: "image", data: "?", mimeType: "text/plain" }],
    }).success,
    false,
  );
});
