/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { EngineEvent, Response } from "@olivercode/contracts";
import { issue } from "../../composer/model.ts";
import { MockEngine } from "../../mock/engine.ts";

function model(scene: string) {
  const engine = new MockEngine(scene, false, true);
  const events: EngineEvent[] = [];
  engine.subscribe((e) => events.push(EngineEvent.parse(e)));
  async function read(taskId: string) {
    const c = Response.parse(await engine.request({ type: "conversation", taskId }));
    assert.ok(c.type === "conversation");
    return c;
  }
  const kinds = () =>
    events.splice(0).map((e) => (e.type === "receipt" ? e.receipt.status : e.type));
  return { engine, read, kinds };
}
test("创建、开始和插话在引擎事件流上分开，所有回执都可重放", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, read, kinds } = model("done");
  const projectDir = "D:\\书稿",
    taskId = "docs";
  await issue(engine, { type: "trust", projectDir });
  assert.deepEqual(kinds(), ["project", "done"]);
  const create = {
    type: "create",
    agentId: "codex",
    projectDir: "d:/书稿/",
    taskId,
    text: "检查段落",
  } as const;
  assert.equal((await issue(engine, create, "create-1")).status, "accepted");
  assert.deepEqual(kinds(), ["project", "task", "turn", "entry", "accepted"]);
  ctx.mock.timers.tick(20);
  assert.deepEqual(kinds(), ["task", "turn", "snapshot_progress"]);
  ctx.mock.timers.tick(800);
  assert.deepEqual(kinds().slice(-3), ["task", "entry", "turn"]);
  await issue(engine, { type: "enqueue", taskId, queueId: "add", text: "加一页", when: "now" });
  assert.deepEqual(kinds(), ["queue", "done", "accepted", "queue", "queue", "entry", "done"]);
  const c = await read(taskId);
  assert.equal(c.queue.length, 0);
  assert.equal(c.entries.at(-1)?.kind, "message");
  for (let i = 0; i < 12; i++) ctx.mock.timers.tick(500);
  assert.equal((await issue(engine, create, "create-1")).status, "done");
  assert.equal((await read(taskId)).turns.length, 1);
});
test("停止时暂停队列，改文字保留附件，只有明确发送才开始下一轮", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, read, kinds } = model("steer");
  const taskId = "form",
    queueId = "color";
  const attachments = [{ type: "file" as const, path: "首页.html" }];
  await issue(engine, { type: "edit_queued", taskId, queueId, text: "新文字", attachments });
  await issue(engine, { type: "stop", taskId });
  await issue(engine, { type: "edit_queued", taskId, queueId, text: "再改" });
  ctx.mock.timers.tick(60000);
  const c = await read(taskId);
  assert.ok(c.queue[0]?.paused);
  assert.deepEqual(c.queue[0].attachments, attachments);
  assert.equal(c.task.state, "stopped");
  kinds();
  await issue(engine, { type: "send_queued", taskId, queueId });
  assert.deepEqual(kinds(), [
    "queue",
    "done",
    "project",
    "task",
    "turn",
    "queue",
    "entry",
    "accepted",
  ]);
  assert.equal((await read(taskId)).queue.length, 0);
});
test("从这里重来遇到文件冲突什么都不删，只退对话不保留空轮次", async () => {
  const { engine, read, kinds } = model("rewind");
  const before = await read("done");
  const first = before.entries[0];
  assert.ok(first);
  const rewind = { type: "rewind", taskId: "done", entryId: first.entryId, files: true } as const;
  const r = await issue(engine, rewind);
  assert.deepEqual(kinds(), ["accepted", "project", "conflict", "project"]);
  assert.equal(r.status, "conflict");
  assert.deepEqual(await read("done"), before);
  await issue(engine, { ...rewind, files: false });
  assert.deepEqual(kinds(), ["entries_removed", "task", "done"]);
  const after = await read("done");
  assert.equal(after.turns.length, 0);
  assert.equal(after.entries.length, 0);
  assert.equal(after.task.state, "stopped");
  assert.notEqual(after.task.turnId, before.task.turnId);
});
test("混入用户改动要再次确认，进行中不能重来，换 AI 清除旧会话和权限", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, read, kinds } = model("paused");
  const taskId = "book";
  const first = (await read(taskId)).entries[0];
  assert.ok(first);
  const cmd = { type: "rewind", taskId, entryId: first.entryId, files: true } as const;
  await assert.rejects(issue(engine, cmd), /mixed_changes_confirmation_required/);
  assert.equal((await read(taskId)).entries[0]?.entryId, first.entryId);
  assert.equal((await issue(engine, { ...cmd, confirmMixedChanges: true })).status, "done");
  const busy = (await read("form")).entries[0];
  assert.ok(busy);
  await assert.rejects(
    issue(engine, { ...cmd, taskId: "form", entryId: busy.entryId }),
    /task_busy/,
  );
  await issue(engine, { type: "set_permission", taskId: "form", permission: "all" });
  kinds();
  await issue(engine, { type: "switch_agent", taskId: "form", agentId: "claude" });
  const c = await read("form");
  assert.equal(c.task.permission, "ask");
  assert.equal(c.task.sessionId, undefined);
  assert.equal(c.entries.at(-1)?.kind, "divider");
  assert.deepEqual(kinds().slice(-3), ["entry", "task", "done"]);
});
