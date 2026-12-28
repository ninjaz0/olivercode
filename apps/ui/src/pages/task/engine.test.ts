/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { EngineEvent, Response } from "@olivercode/contracts";
import { statusOf } from "../../app/status.ts";
import { clock } from "../../app/time.ts";
import { issue } from "../../composer/model.ts";
import { text as diff } from "../../diff/text.ts";
import { MockEngine } from "../../mock/engine.ts";
import { elapsedClock, stepDuration } from "./text.ts";
import { timeline } from "./timeline.ts";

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
  const divider = c.entries.at(-1);
  assert.ok(divider?.kind === "divider" && divider.permissionReset);
  assert.match(timeline([divider], [], "all")[0]?.text ?? "", /换成 Claude Code.*权限回到每次都问/);
  assert.doesNotMatch(
    timeline([{ ...divider, permissionReset: false }], [], "all")[0]?.text ?? "",
    /权限回到/,
  );
  assert.deepEqual(kinds().slice(-3), ["entry", "task", "done"]);
});

test("侧栏按请求是否明确给提示，保留原标题，答复后清除提示", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, read } = model("vague");
  const { task } = await read("inv");
  assert.equal(task.pending, "要运行命令");
  assert.equal(task.pendingUnclear, "command");
  assert.equal(statusOf(task).text, "没说清要运行什么");
  assert.equal(statusOf({ ...task, pendingUnclear: "action" }).text, "没说清要做什么");
  assert.equal(statusOf({ ...task, pendingUnclear: undefined }).text, task.pending);
  await issue(engine, { type: "approve", taskId: "inv", requestId: "inv-q", optionId: "no" });
  const result = (await read("inv")).task;
  assert.equal(result.pendingUnclear, undefined);
  assert.equal(result.pending, undefined);
  assert.ok(!result.backingUp);
});
test("从轮前备份到步骤进行中，列表和对话的时间保持一致", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const { engine, read } = model("done");
  const taskId = "step-clock",
    projectDir = "D:\\记录";
  await issue(engine, { type: "trust", projectDir });
  await issue(engine, { type: "create", taskId, projectDir, agentId: "codex", text: "整理" });
  ctx.mock.timers.tick(20);
  const started = await read(taskId);
  assert.equal(started.task.backingUp, true);
  assert.equal(started.turns[0]?.backedUpAt, undefined);
  assert.equal(
    statusOf({ ...started.task, progress: { current: 2, total: 4, label: "检查" } }).text,
    "先备份一遍",
  );
  ctx.mock.timers.tick(800);
  const running = await read(taskId);
  assert.ok(!running.task.backingUp);
  const before = running.turns[0];
  assert.ok(before?.backedUpAt && before.before);
  assert.ok(before.steps?.[0]?.startedAt);
  assert.equal(before.steps[0].endedAt, undefined);
  assert.equal(before.steps[1]?.startedAt, undefined);
  ctx.mock.timers.tick(700);
  const updated = await read(taskId);
  const turn = updated.turns[0];
  assert.ok(turn?.steps?.[0]?.endedAt);
  assert.equal(turn.steps[0].startedAt, before.steps[0].startedAt);
  assert.equal(turn.steps[1]?.startedAt, turn.steps[0].endedAt);
  assert.equal(turn.backedUpAt, before.backedUpAt);
  assert.equal(turn.steps[0].endedAt - before.steps[0].startedAt, 700);
  assert.deepEqual(updated.entries.find((e) => e.kind === "plan")?.steps, turn.steps);
  for (let i = 0; i < 5; i++) ctx.mock.timers.tick(300);
  assert.deepEqual((await read(taskId)).turns[0]?.steps?.[0], turn.steps[0]);
});
test("整轮和每步计时各用对应格式，旧记录没时间不猜测", async () => {
  const { turns } = await model("done").read("done");
  const turn = turns[0];
  assert.ok(turn?.backedUpAt && turn.steps?.[0]);
  assert.equal(elapsedClock(4000), "0:04");
  assert.equal(elapsedClock(135999), "2:15");
  assert.equal(elapsedClock(-100), "0:00");
  assert.deepEqual(turn.steps.map(stepDuration), ["24 秒", "1 分 50 秒", "2 分 06 秒", "52 秒"]);
  const step = turn.steps[0];
  assert.equal(stepDuration({ ...step, startedAt: undefined }), undefined);
  assert.equal(stepDuration({ ...step, endedAt: undefined }), undefined);
  assert.equal(stepDuration({ ...step, endedAt: 0 }), undefined);
  assert.equal(stepDuration({ ...step, status: "in_progress" }), undefined);
  assert.equal(diff.undoHint(clock(turn.backedUpAt, "24")), "选中的文件会回到 10:19 的样子。");
  assert.equal(diff.undoHint(), "选中的文件会回到这一轮开始前的样子。");
});

test("指挥台新任务有备份进度，备份完成前没有快照和时间", async () => {
  const { read, kinds } = model("boardnew");
  const { task, turns } = await read("home");
  assert.equal(task.title, "做一个个人主页，带作品和联系方式");
  assert.equal(task.backingUp, true);
  assert.equal(task.state, "running");
  assert.equal(turns[0]?.before, undefined);
  assert.equal(turns[0]?.backedUpAt, undefined);
  assert.deepEqual(kinds(), ["snapshot_progress"]);
  assert.notEqual(statusOf(task).text, statusOf({ ...task, backingUp: undefined }).text);
});

test("侧栏进度和待同意标题去掉项目路径，项目外的长路径保住文件名", async () => {
  const { task } = await model("approve").read("inv");
  const workDir = "D:\\客户 资料\\网站";
  const pending = "Edit D:\\客户 资料\\网站\\src\\app.ts";
  assert.equal(statusOf({ ...task, workDir, pending }).text, "Edit src\\app.ts");
  const external = `Read C:\\归档\\${"q".repeat(140)}\\最终方案.md`;
  assert.match(statusOf({ ...task, workDir, pending: external }).text, /…最终方案.md$/);
  const progress = { current: 2, total: 3, label: "Edit d:/客户 资料/网站/src/首页.html" };
  assert.equal(
    statusOf({ ...task, workDir, progress, state: "running" }).text,
    "第 2 步，Edit src/首页.html",
  );
});

test("跳过轮前备份先发布进度结束和标记，再完成回执，过期或重复点击不误跳下一轮", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, kinds, read } = model("backup");
  const cmd = { type: "skip_backup", taskId: "form" } as const;
  await read("form");
  kinds();
  const first = await issue(engine, cmd, "skip-1");
  assert.equal(first.status, "done");
  assert.deepEqual(kinds(), ["snapshot_progress", "task", "turn", "done"]);
  assert.deepEqual(await issue(engine, cmd, "skip-1"), first);
  await assert.rejects(issue(engine, cmd), /backup_not_running/);
  assert.deepEqual(kinds(), []);
  for (let i = 0; i < 8; i++) ctx.mock.timers.tick(1000);
  const c = await read("form");
  assert.equal(c.task.backupSkipped, "user");
  assert.equal(c.turns[0]?.noBackup, true);
  assert.equal(c.turns[0]?.before, undefined);
  assert.equal(c.turns[0]?.after, undefined);
  await assert.rejects(
    engine.request({ type: "task_changes", taskId: "form" }),
    /snapshots_unavailable/,
  );
});
test("准备副本和记录改动都不能跳过，计时在 AI 结束时停止", async () => {
  for (const scene of ["copying", "recording"]) {
    const { engine, read } = model(scene);
    const events: EngineEvent[] = [];
    engine.subscribe((e) => events.push(EngineEvent.parse(e)));
    const c = await read("form");
    const event = events.find((e) => e.type === "snapshot_progress");
    assert.ok(event && event.progress.bytes > 0 && event.progress.files > 0);
    assert.equal(!!event.progress.copying, scene === "copying");
    if (scene === "recording") assert.equal(c.turns[0]?.agentEndedAt, c.task.endedAt);
    await assert.rejects(
      issue(engine, { type: "skip_backup", taskId: "form" }),
      /backup_not_running/,
    );
  }
});
test("旧步骤估算能被中止，仅取消相同编号", async () => {
  const { engine } = model("done");
  const first = engine.request({ type: "step_estimate", requestId: "a", days: 30 });
  const second = engine.request({ type: "step_estimate", requestId: "b", days: 90 });
  await engine.request({ type: "cancel_step_estimate", requestId: "a" });
  const a = Response.parse(await first),
    b = Response.parse(await second);
  assert.ok(a.type === "step_estimate" && a.cancelled);
  assert.ok(b.type === "step_estimate" && !b.cancelled && b.bytes > 0 && b.days === 90);
});
