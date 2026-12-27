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
        status: "pending",
        options: [{ optionId: "a/b", name: "一次", kind: "custom" }],
      },
    },
  };
  assert.deepEqual(EngineEvent.parse(JSON.parse(JSON.stringify(event))), event);
});
