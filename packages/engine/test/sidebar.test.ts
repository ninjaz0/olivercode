import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./fixture.ts";

test("另一窗口改回相同位置，旧撤销仍被拒绝，原置顶顺序可恢复", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  await f.create();
  await f.wait("completed");
  const pin = async (pinned: boolean, pinnedAt?: number, expectedRevision?: number) =>
    f.send({
      type: "pin",
      taskId: "t",
      pinned,
      pinnedAt,
      expectedRevision,
      commandId: crypto.randomUUID(),
    });
  await pin(true, 42);
  await pin(false);
  const version = (await f.conversation()).task.sidebarRevision;
  assert.ok(version);
  await pin(true, 42, version);
  assert.equal((await f.conversation()).task.pinnedAt, 42);
  await pin(false);
  await assert.rejects(pin(true, 42, version), /changed/);
  assert.equal((await f.conversation()).task.pinned, false);
});
