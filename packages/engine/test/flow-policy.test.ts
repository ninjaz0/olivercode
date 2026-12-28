import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fixture } from "./fixture.ts";

test("工作流任务的权限只可收紧，审批仍交给原任务", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "text", text: "好了" }]] });
  await f.trust();
  const flowRunId = randomUUID();
  await f.send({
    type: "create",
    taskId: "t",
    flowRunId,
    agentId: "test",
    commandId: "a",
    text: "检查",
    projectDir: f.projectDir,
    permission: "edit",
  });
  const { task } = await f.wait("completed");
  assert.equal(task.flowRunId, flowRunId);
  const result = await f.send({
    type: "set_permission",
    taskId: "t",
    commandId: "b",
    permission: "ask",
  });
  assert.ok(result.type === "receipt" && result.status === "done");
  await assert.rejects(
    f.send({ type: "set_permission", taskId: "t", commandId: "c", permission: "all" }),
    /permission_restricted/,
  );
  assert.equal((await f.conversation()).task.permission, "ask");
});
