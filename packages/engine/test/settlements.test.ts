import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AppSettings } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

test("settlement needs consent for exactly this delay, rechecks preview and undoes only unchanged boxes", async (t) => {
  assert.equal(AppSettings.parse({}).autoSettleDays, 0);
  const f = await fixture(t, { turns: Array.from({ length: 10 }, () => []) }, 3, undefined, {
    autoSettleDays: 7,
  });
  await f.trust();
  for (const taskId of ["pinned", "late", "optOut", "unread", "timer", "snooze", "a", "b"]) {
    await f.send({
      type: "create",
      taskId,
      commandId: `make${taskId}`,
      text: "原话",
      agentId: "test",
      projectDir: f.projectDir,
      scheduleId: taskId === "timer" ? "s" : undefined,
    });
    await f.wait("completed", taskId);
    if (taskId !== "unread")
      await f.send({ type: "mark_read", taskId, commandId: `read${taskId}`, unread: false });
  }
  await f.send({ type: "pin", taskId: "pinned", commandId: "pin", pinned: true });
  await f.send({ type: "set_auto_settle", taskId: "optOut", commandId: "never", enabled: false });
  await f.send({ type: "set_box", taskId: "snooze", commandId: "later", box: "snoozed" });
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 8 * 86400000);
  await f.reopen();
  const view = await f.send({ type: "settlement_preview", days: 7 });
  assert.ok(view.type === "settlement_preview");
  assert.deepEqual(
    view.candidates.map((t) => t.taskId),
    ["late", "a", "b"],
  );
  assert.equal((await f.conversation("a")).task.box, "active");
  await f.send({ type: "rename", taskId: "late", commandId: "rename", title: "刚改过" });
  const confirm = {
    type: "confirm_settlement",
    commandId: "yes",
    previewId: view.previewId,
  } as const;
  const result = await f.send(confirm);
  assert.ok(result.type === "receipt" && result.settlementId);
  assert.deepEqual(result.affected, ["a", "b"]);
  await f.reopen();
  assert.deepEqual(await f.send(confirm), result);
  await f.send({ type: "send", taskId: "a", text: "再做", commandId: "again" });
  const next = await f.wait("completed", "a");
  assert.equal(next.task.box, "active");
  assert.equal(next.task.settledBy, undefined);
  const batches = await f.send({ type: "settlement_batches" });
  assert.ok(batches.type === "settlement_batches" && batches.confirmedDays === 7);
  assert.deepEqual(batches.batches[0]?.taskIds, ["b"]);
  const undone = await f.send({
    type: "undo_settlement",
    commandId: "undo",
    batchId: result.settlementId,
  });
  assert.ok(undone.type === "receipt");
  assert.deepEqual(undone.affected, ["b"]);
  await f.engine.updateSettings({ autoSettleDays: 0 });
  await f.reopen();
  const after = await f.send({ type: "settlement_batches" });
  assert.ok(after.type === "settlement_batches" && !after.confirmedDays);
  clock.mock.restore();
});

test("unsaved copies remain active and a stale preview cannot conceal the next turn", async (t) => {
  const f = await fixture(
    t,
    { turns: [[{ op: "write", name: "未放回", text: "test" }], []] },
    3,
    undefined,
    { autoSettleDays: 1 },
  );
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "make",
    text: "写",
    copy: {},
    projectDir: f.projectDir,
    agentId: "test",
  });
  await f.wait("completed");
  await f.send({ type: "mark_read", taskId: "t", commandId: "read", unread: false });
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 2 * 86400000);
  const view = await f.send({ type: "settlement_preview", days: 1 });
  assert.ok(view.type === "settlement_preview" && !view.candidates.length);
  await f.engine.updateSettings({ autoSettleDays: 2 });
  await assert.rejects(
    f.send({ type: "confirm_settlement", commandId: "stale", previewId: view.previewId }),
    /stale_preview/,
  );
  clock.mock.restore();
});

test("a legacy folder without workspace metadata survives preview and handoff without any data migration", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  await f.create();
  const { task } = await f.wait("completed");
  await f.send({ type: "mark_read", commandId: "read", taskId: "t", unread: false });
  await f.engine.close();
  const db = new DatabaseSync(join(f.root, "data", "engine.sqlite"));
  try {
    db.exec(
      "UPDATE records SET body=json_remove(json_set(body,'$.updatedAt',1),'$.workspace') WHERE bucket='tasks' AND id='t'",
    );
  } finally {
    db.close();
  }
  await f.reopen();
  const preview = await f.send({ type: "settlement_preview", days: 7 });
  assert.ok(preview.type === "settlement_preview" && preview.candidates[0]?.taskId === "t");
  const other = join(f.root, "elsewhere");
  mkdirSync(other);
  await f.trust(other);
  const moved = await f.send({
    type: "move_task",
    commandId: "move",
    taskId: "t",
    turnId: task.turnId,
    newTaskId: "else",
    projectDir: other,
  });
  assert.ok(moved.type === "receipt" && moved.status === "done");
});
