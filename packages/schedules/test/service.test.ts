import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type ScheduleRun, SchedulesApi } from "@olivercode/contracts";
import { pendingSeeds } from "../src/index.ts";
import { draft, fixture, minute, start, toolWork } from "./fixtures.ts";

test("启动只补最近的一次，时钟回拨、停开和二次重启不重复，改动从现在算", async (t) => {
  const f = await fixture(t);
  const { scheduleId: id } = await f.save();
  await f.restart(start + 18 * minute);
  const runs = await f.runs(id);
  assert.deepEqual(
    runs.map((r) => [r.state, r.dueAt]),
    [
      ["running", start + 15 * minute],
      ["missed", start + 10 * minute],
      ["missed", start + 5 * minute],
    ],
  );
  assert.equal((await f.get(id)).nextAt, start + 20 * minute);
  const taskId = runs[0]?.taskId;
  assert.ok(taskId);
  f.engine.set(taskId, "completed");
  assert.equal((await f.runs(id))[0]?.state, "done");
  await f.restart(start + 5 * minute);
  await f.api.setEnabled({ scheduleId: id, enabled: false });
  const again = await f.api.setEnabled({ scheduleId: id, enabled: true });
  assert.equal(again.nextAt, start + 20 * minute);
  await f.clock.jump(start + 15 * minute);
  assert.equal(f.engine.commands.size, 1);
  await f.clock.jump(start + 20 * minute);
  assert.equal(f.engine.commands.size, 2);
  f.clock.time = start + 58 * minute;
  assert.equal(
    (await f.save({ cadence: { kind: "every", minutes: 15 } }, id)).nextAt,
    start + 73 * minute,
  );
  assert.equal((await f.runs(id)).length, 4);
});

test("睡眠后关闭补做的只记错过，三分钟以内照常做，超过 24 天与一次性到点", async (t) => {
  const f = await fixture(t);
  const { scheduleId: id } = await f.save({ catchUp: false });
  await f.clock.jump(start + 19 * minute);
  assert.deepEqual(
    (await f.runs(id)).map((r) => r.state),
    ["missed", "missed", "missed"],
  );
  await f.restart(start + 22 * minute);
  assert.equal((await f.runs(id))[0]?.state, "running");
  const at = start + 35 * 86400000;
  const once = await f.save({ cadence: { kind: "once", at } });
  await f.clock.jump(at);
  assert.equal((await f.get(once.scheduleId)).enabled, false);
  assert.equal((await f.runs(once.scheduleId)).length, 1);
  assert.equal((await f.runs(id)).length, 200);
  assert.equal((await f.runs(id)).at(-1)?.state, "running");
  assert.equal((await f.runs(id))[0]?.state, "skipped");
  await assert.rejects(
    f.api.setEnabled({ scheduleId: once.scheduleId, enabled: true }),
    /past_time/,
  );
  await assert.rejects(f.save({ cadence: { kind: "once", at } }), /past_time/);
});

test("时区刷新重新换算日历时刻，已消费的本地日期不会因向西旅行再做一次", async (t) => {
  const old = process.env.TZ;
  t.after(() => {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  });
  process.env.TZ = "Etc/UTC";
  const f = await fixture(t);
  const at = Date.UTC(2028, 0, 2, 0);
  f.clock.time = at;
  const { scheduleId: id } = await f.save({ cadence: { kind: "daily", time: "09:00" } });
  f.clock.refreshZone = () => {
    process.env.TZ = "Asia/Shanghai";
  };
  await f.clock.jump(at + minute);
  assert.equal((await f.get(id)).nextAt, at + 60 * minute);
  await f.clock.jump(at + 60 * minute);
  f.clock.refreshZone = () => {
    process.env.TZ = "America/Los_Angeles";
  };
  await f.clock.jump(at + 17 * 60 * minute);
  assert.equal((await f.get(id)).nextAt, at + 41 * 60 * minute);
  assert.equal((await f.runs(id)).length, 1);
});

test("接着做、等待、跳过、存档恢复、保留更严权限、删除后重建，带文件只放第一轮", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ work: toolWork, mode: "same", quiet: true });
  const input = { scheduleId };
  const [first, second] = await Promise.all([f.api.runNow(input), f.api.runNow(input)]);
  const taskId = first.taskId;
  assert.ok(taskId);
  assert.equal(second.state, "skipped");
  assert.equal((await f.get(scheduleId)).nextAt, start + 5 * minute);
  const create = f.engine.commands.get(first.runId);
  assert.ok(create?.type === "create");
  assert.equal(create.seedId, "seed-1");
  assert.equal(create.scheduleId, scheduleId);
  assert.equal(create.report, "if_needed");
  assert.equal(create.permission, "ask");
  assert.equal(create.text, "写日报 订单");
  f.engine.set(taskId, "awaiting_approval");
  assert.equal((await f.runs(scheduleId))[1]?.state, "waiting");
  await f.clock.jump(start + 5 * minute);
  assert.equal((await f.runs(scheduleId))[0]?.state, "skipped");
  f.engine.set(taskId, "completed", { box: "archived", permission: "all" });
  const next = await f.api.runNow(input);
  assert.equal(next.taskId, taskId);
  assert.deepEqual(
    [...f.engine.commands.values()].map((c) => c.type),
    ["create", "set_box", "set_permission", "send"],
  );
  const send = f.engine.commands.get(next.runId);
  assert.ok(send?.type === "send");
  assert.equal(send.report, "if_needed");
  assert.deepEqual(f.tools.released, ["seed-2"]);
  assert.equal(f.engine.tasks.get(taskId)?.permission, "ask");
  f.engine.set(taskId, "completed");
  await f.save({ work: toolWork, mode: "same", permission: "all" }, scheduleId);
  await f.api.runNow(input);
  assert.equal(f.engine.tasks.get(taskId)?.permission, "ask");
  f.engine.set(taskId, "completed");
  f.engine.delete(taskId);
  const fresh = await f.api.runNow(input);
  assert.notEqual(fresh.taskId, taskId);
  assert.equal(f.engine.commands.get(fresh.runId)?.type, "create");
});

test("任务被用户占用或在等待回答时不排队，额度、登录、中断有明确结果", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ mode: "same" });
  const run = await f.api.runNow({ scheduleId });
  assert.ok(run.taskId);
  f.engine.set(run.taskId, "awaiting_answer");
  assert.equal((await f.runs(scheduleId))[0]?.state, "waiting");
  f.engine.set(run.taskId, "quota_exhausted");
  assert.equal((await f.runs(scheduleId))[0]?.reason, "quota_exhausted");
  f.engine.set(run.taskId, "running", { turnId: "user" });
  assert.equal((await f.api.runNow({ scheduleId })).state, "skipped");
  f.engine.set(run.taskId, "completed");
  for (const state of ["login_required", "interrupted", "stopped"] as const) {
    await f.api.runNow({ scheduleId });
    f.engine.set(run.taskId, state);
    const last = (await f.runs(scheduleId))[0];
    assert.equal(last?.state, "failed");
    assert.equal(last?.reason, state);
  }
});

test("发出前断开与回执丢失都只执行一次，重启保留工具原文和编号", async (t) => {
  for (const phase of ["before", "after"] as const) {
    const f = await fixture(t);
    const { scheduleId } = await f.save({ mode: "same", work: toolWork });
    f.engine.offline = phase;
    const run = await f.api.runNow({ scheduleId });
    assert.equal(run.reason, "confirming");
    assert.deepEqual([...(await pendingSeeds(f.dir))], ["seed-1"]);
    await assert.rejects(f.save({}, scheduleId), /schedule_pending/);
    f.engine.offline = undefined;
    await f.restart();
    const recovered = await f.runs(scheduleId);
    assert.equal(recovered[0]?.state, "running");
    assert.equal(f.tools.seeds, 1);
    assert.equal(f.engine.commands.size, 1);
    const original = f.engine.requests.find((c) => c.type === "create");
    assert.deepEqual(f.engine.commands.get(run.runId), original);
    assert.equal((await pendingSeeds(f.dir)).size, 0);
    assert.ok(run.taskId);
    f.engine.set(run.taskId, "completed");
    assert.equal((await f.runs(scheduleId))[0]?.state, "done");
    f.engine.offline = phase;
    const again = await f.api.runNow({ scheduleId });
    f.engine.offline = undefined;
    await f.restart();
    assert.equal((await f.runs(scheduleId))[0]?.runId, again.runId);
    const sends = f.engine.requests.filter((r) => r.type === "send");
    assert.equal(sends.length, 2);
    assert.deepEqual(sends[0], sends[1]);
    assert.equal(f.engine.commands.size, 2);
    assert.equal(f.tools.seeds, 2);
  }
});

test("断开发送后用户先开了新一轮，不能把用户的结果认作定时任务的回执", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ mode: "same" });
  const first = await f.api.runNow({ scheduleId });
  assert.ok(first.taskId);
  f.engine.set(first.taskId, "completed");
  f.engine.offline = "before";
  const sent = await f.api.runNow({ scheduleId });
  await assert.rejects(f.api.setEnabled({ scheduleId, enabled: false }), /schedule_pending/);
  f.engine.offline = undefined;
  f.engine.set(first.taskId, "running", { turnId: "user" });
  await f.restart();
  const [last] = await f.runs(scheduleId);
  assert.equal(last?.runId, sent.runId);
  assert.equal(last?.state, "skipped");
  assert.equal(last?.reason, "task_busy");
  assert.equal(f.engine.commands.size, 1);
});

test("条件不满足时不派发，一次问题只提醒一次，恢复后清除，权限与标题原样传入", async (t) => {
  const f = await fixture(t);
  const title = "<img src=x onerror=alert(1)>";
  const { scheduleId } = await f.save({ title, work: toolWork });
  const events: ScheduleRun[] = [];
  f.service.subscribe((e) => {
    const event = SchedulesApi.events.parse(e);
    if (event.type === "run") events.push(event.run);
  });
  for (const problem of ["untrusted", "folder_missing", "agent_missing", "tool_missing"] as const) {
    f.engine.trusted = problem !== "untrusted";
    f.engine.missing = problem === "folder_missing";
    f.options.agentAvailable = () => problem !== "agent_missing";
    f.tools.missing = problem === "tool_missing";
    const run = await f.api.runNow({ scheduleId });
    assert.equal(run.reason, problem);
    const id = (await f.get(scheduleId)).problemId;
    assert.ok(id);
    await f.api.runNow({ scheduleId });
    await f.restart();
    await f.runs(scheduleId);
    assert.equal((await f.get(scheduleId)).problemId, id);
    f.engine.trusted = true;
    f.engine.missing = false;
    f.options.agentAvailable = () => true;
    f.tools.missing = false;
    await f.clock.jump(f.clock.time + minute);
    assert.equal((await f.get(scheduleId)).problem, undefined);
  }
  assert.equal(events[0]?.state, "failed");
  f.options.agentAvailable = () => "login_required";
  assert.equal((await f.api.runNow({ scheduleId })).reason, "login_required");
  assert.equal(f.engine.commands.size, 0);
  f.options.agentAvailable = () => true;
  const run = await f.api.runNow({ scheduleId });
  const command = f.engine.commands.get(run.runId);
  assert.ok(command?.type === "create");
  assert.equal(command.title, title);
  assert.equal(command.projectDir, draft.projectDir);
});

test("删除、跨重启撤销，损坏的原文件先备份，其他任务仍能用", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save();
  const other = await f.save();
  const undo = await f.api.remove({ scheduleId });
  const damaged = join(f.dir, `${other.scheduleId}.json`);
  await writeFile(damaged, "{broken");
  await f.restart(start + 10 * minute);
  assert.deepEqual(await f.api.list({}), { schedules: [], damaged: 1 });
  const backup = (await readdir(f.dir)).find((n) => n.startsWith(`${other.scheduleId}.json.bad-`));
  assert.ok(backup);
  assert.equal(await readFile(join(f.dir, backup), "utf8"), "{broken");
  assert.equal((await f.api.restore(undo)).nextAt, start + 15 * minute);
  await assert.rejects(f.api.restore(undo), /not_found/);
  assert.equal((await f.runs(scheduleId)).length, 0);
  await assert.rejects(f.api.remove({ scheduleId: "../../x" }), /not_found/);
});

test("一个卡住的请求不妨碍另一个到点，也不阻塞时间预览", async (t) => {
  const f = await fixture(t);
  const slow = await f.save({ cadence: { kind: "once", at: start + 1 } });
  const fast = await f.save({ cadence: { kind: "once", at: start + 1000 } });
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  f.engine.gate = (c) => {
    if (c.type === "create" && c.scheduleId === slow.scheduleId) {
      started.resolve();
      return gate.promise;
    }
  };
  const pending = f.clock.jump(start + 1);
  await started.promise;
  try {
    assert.equal(f.clock.ms, 999);
    await f.clock.jump(start + 1000);
    assert.equal((await f.runs(fast.scheduleId))[0]?.state, "running");
    assert.equal((await f.api.preview({ cadence: draft.cadence })).times.length, 3);
  } finally {
    gate.resolve();
    await pending;
  }
});

test("300 条任务共用一次唤醒，连续每分钟触发，只处理到点的任务", async (t) => {
  const f = await fixture(t);
  const jobs = await Promise.all(
    Array.from({ length: 300 }, (_, i) =>
      f.save({ cadence: { kind: "once", at: start + (i + 1) * minute } }),
    ),
  );
  await f.clock.jump(start + 30000);
  assert.equal(f.engine.requests.length, 0);
  for (let i = 1; i <= 5; i++) await f.clock.jump(start + i * minute);
  assert.equal(f.engine.commands.size, 5);
  assert.equal(f.engine.requests.filter((r) => r.type === "project").length, 5);
  assert.equal(f.engine.requests.filter((r) => r.type === "tasks").length, 0);
  assert.equal((await f.api.list({})).schedules.length, jobs.length);
});

test("启动读引擎失败会定时重试，快照期间的删除事件优先，不向被删的任务发消息", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ mode: "same" });
  const first = await f.api.runNow({ scheduleId });
  const taskId = first.taskId;
  assert.ok(taskId);
  f.engine.set(taskId, "completed");
  await f.runs(scheduleId);
  const original = f.engine.request.bind(f.engine);
  let fail = true;
  f.engine.request = async (message) => {
    const result = await original(message);
    if (message.type === "tasks") {
      if (fail) throw new Error("unavailable");
      f.engine.delete(taskId);
    }
    return result;
  };
  await assert.rejects(f.restart(start + 5 * minute), /unavailable/);
  assert.equal(f.engine.listeners.size, 0);
  fail = false;
  await f.clock.jump(start + 6 * minute);
  assert.equal(f.engine.listeners.size, 1);
  const [latest] = await f.runs(scheduleId);
  assert.ok(latest);
  assert.equal(latest.dueAt, start + 5 * minute);
  assert.equal(f.engine.commands.get(latest.runId)?.type, "create");
  assert.notEqual(latest.taskId, taskId);
});

test("一次性任务失败后也检测修复，不补第二次，改成新时间才重新启用", async (t) => {
  const f = await fixture(t);
  const at = start + minute;
  const { scheduleId } = await f.save({ cadence: { kind: "once", at } });
  f.engine.trusted = false;
  await f.clock.jump(at);
  const blocked = await f.get(scheduleId);
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.problem, "untrusted");
  f.engine.trusted = true;
  await f.clock.jump(at + minute);
  const ready = await f.get(scheduleId);
  assert.equal(ready.problem, undefined);
  assert.equal(ready.enabled, false);
  assert.equal(f.engine.commands.size, 0);
  await f.clock.jump(start);
  await assert.rejects(f.save({ cadence: { kind: "once", at } }, scheduleId), /past_time/);
  const moved = await f.save({ cadence: { kind: "once", at: at + 3 * minute } }, scheduleId);
  assert.equal(moved.enabled, true);
  await f.clock.jump(at + 3 * minute);
  assert.equal(f.engine.commands.size, 1);
  assert.deepEqual(
    (await f.runs(scheduleId)).map((r) => r.state),
    ["running", "failed"],
  );
});

test("运行中切换到当前偏移相同、未来夏令时不同的时区，也要立刻更新下一次", async (t) => {
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  process.env.TZ = "America/Phoenix";
  const f = await fixture(t);
  const now = Date.UTC(2028, 2, 10, 20);
  f.clock.time = now;
  const first = await f.save({ cadence: { kind: "weekly", days: [7], time: "09:00" } });
  assert.equal(first.nextAt, Date.UTC(2028, 2, 12, 16));
  f.clock.refreshZone = () => {
    process.env.TZ = "America/Denver";
  };
  await f.clock.jump(now + 30000);
  assert.equal((await f.get(first.scheduleId)).nextAt, Date.UTC(2028, 2, 12, 15));
  assert.equal(f.engine.commands.size, 0);
});

test("续做未确认时用户已换到权限更宽的轮次，不代用户放行，失败记录也不指向用户那一轮", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ mode: "same" });
  const first = await f.api.runNow({ scheduleId });
  assert.ok(first.taskId);
  f.engine.set(first.taskId, "completed");
  f.engine.offline = "before";
  await f.api.runNow({ scheduleId });
  f.engine.offline = undefined;
  f.engine.set(first.taskId, "completed", { turnId: "other", permission: "all" });
  await f.restart();
  const [last] = await f.runs(scheduleId);
  assert.equal(last?.state, "failed");
  assert.equal(last?.reason, "permission_changed");
  assert.equal(last?.taskId, undefined);
  assert.equal(last?.entryId, undefined);
  assert.equal(last?.startedAt, undefined);
  assert.equal(f.engine.commands.size, 1);
});
