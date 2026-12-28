import assert from "node:assert/strict";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ScheduleDraft } from "@olivercode/contracts";
import { fixture as real, temporary } from "../../engine/test/fixture.ts";
import { type Script, trace } from "../../testing-agent/src/index.ts";
import { conditions, createSchedules, systemClock } from "../src/index.ts";
import { fixture, minute, start } from "./fixtures.ts";

async function setup(t: TestContext, script: Script, overrides: Partial<ScheduleDraft> = {}) {
  const temp = temporary(t);
  const f = await real(t, script, 3, temp);
  await f.trust();
  const dir = join(temp.root, "schedules");
  const open = () =>
    createSchedules({
      engine: f.engine,
      dir,
      clock: systemClock,
      agentAvailable: () => true,
      condition: conditions(),
      tools: {
        list: async () => ({ tools: [] }),
        prepare: async () => {
          throw new Error("unexpected");
        },
      },
    });
  let service = open();
  temp.cleanup.defer(() => service.close());
  const job = ScheduleDraft.parse({
    agentId: "test",
    projectDir: await realpath(f.projectDir),
    work: { kind: "text", text: "检查" },
    cadence: { kind: "every", minutes: 30 },
    mode: "fresh",
    quiet: true,
    ...overrides,
  });
  const { scheduleId } = await service.handlers.save({ schedule: job });
  return {
    f,
    scheduleId,
    run: () => service.handlers.runNow({ scheduleId }),
    runs: async () => (await service.handlers.runs({ scheduleId })).runs,
    get api() {
      return service.handlers;
    },
    restart: async () => {
      await service.close();
      await f.reopen();
      service = open();
      await service.start();
    },
  };
}

test("固定任务每次启动全新会话，无事收好，前一次没读过时仍留在列表", async (t) => {
  const s = await setup(t, { turns: [[], [{ op: "text", text: "要核对。" }], []] });
  const first = await s.run();
  assert.ok(first.taskId);
  const one = await s.f.wait("completed", first.taskId);
  assert.equal(one.task.box, "settled");
  assert.equal(one.task.unread, false);
  assert.equal((await s.run()).taskId, first.taskId);
  const two = await s.f.wait("completed", first.taskId);
  assert.equal(two.task.unread, true);
  assert.equal(two.task.box, "active");
  assert.notEqual(two.task.sessionId, one.task.sessionId);
  await s.restart();
  assert.equal((await s.run()).taskId, first.taskId);
  const last = await s.f.wait("completed", first.taskId);
  assert.equal(last.task.nothingToReport, true);
  assert.equal(last.task.unread, true);
  assert.equal(last.task.box, "active");
  assert.equal(new Set(last.turns.map((r) => r.sessionId)).size, 3);
  assert.deepEqual(
    (await s.runs()).map((r) => r.note),
    ["没什么事", "要核对。", "没什么事"],
  );
  assert.equal(trace(s.f.agentDir).filter((line) => line.startsWith("new ")).length, 3);
});

test("固定目标存档后停用，手动取回再启用，删除任务一并删除安排，重开不复活", async (t) => {
  const f = await fixture(t);
  const { scheduleId } = await f.save({ mode: "fresh" });
  const { taskId } = await f.api.runNow({ scheduleId });
  assert.ok(taskId);
  f.engine.set(taskId, "completed", { box: "archived" });
  await f.runs(scheduleId);
  assert.equal((await f.get(scheduleId)).problem, "target_archived");
  assert.equal((await f.get(scheduleId)).enabled, false);
  assert.equal((await f.api.runNow({ scheduleId })).reason, "target_archived");
  await assert.rejects(f.api.setEnabled({ scheduleId, enabled: true }), /target_archived/);
  f.engine.set(taskId, "completed", { box: "active" });
  assert.equal((await f.api.setEnabled({ scheduleId, enabled: true })).enabled, true);
  f.engine.delete(taskId);
  await assert.rejects(f.runs(scheduleId), /not_found/);
  await f.restart(start + 10 * minute);
  assert.equal((await f.api.list({})).schedules.length, 0);
  assert.equal(f.engine.commands.size, 1);
});

test("等同意时插话退成排队，获准后用新一轮消息定位，不把前一轮当成结果", async (t) => {
  const s = await setup(
    t,
    {
      turns: [
        [{ op: "permission" }, { op: "text", text: "第一轮。" }],
        [{ op: "text", text: "第二轮。" }],
      ],
    },
    { mode: "same", busyPolicy: "next_step" },
  );
  const { taskId } = await s.run();
  assert.ok(taskId);
  const one = await s.f.wait("awaiting_approval", taskId);
  const second = await s.run();
  assert.equal(second.reason, "enqueued");
  const queue = (await s.f.conversation(taskId)).queue;
  assert.equal(queue.length, 1);
  assert.equal(queue[0]?.when, "next_turn");
  assert.equal(queue[0]?.queueId, second.runId);
  const approval = one.entries.find((e) => e.kind === "approval");
  assert.ok(approval?.kind === "approval");
  await s.f.send({
    type: "approve",
    taskId,
    commandId: "agree",
    requestId: approval.approval.requestId,
    optionId: "allow:1",
  });
  await t.waitFor(async () => assert.equal((await s.runs())[0]?.state, "done"), {
    timeout: 15000,
    interval: 20,
  });
  const history = await s.runs();
  assert.deepEqual(
    history.map((h) => h.note),
    ["第二轮。", "第一轮。"],
  );
  assert.notEqual(history[0]?.entryId, history[1]?.entryId);
  assert.equal((await s.f.conversation(taskId)).queue.length, 0);
});

test("运行中下一步插话，停止后只排队，移除后历史说明原因", async (t) => {
  const s = await setup(
    t,
    { turns: [[{ op: "wait", ms: 600 }, { op: "tool", status: "completed" }, { op: "hang" }]] },
    { mode: "same", busyPolicy: "next_step" },
  );
  const { taskId } = await s.run();
  assert.ok(taskId);
  await s.f.wait("running", taskId);
  const next = await s.run();
  assert.equal(next.reason, "enqueued");
  await t.waitFor(() => assert.ok(trace(s.f.agentDir).includes("steer 检查")), {
    timeout: 15000,
    interval: 20,
  });
  await s.f.send({ type: "stop", commandId: "stop", taskId });
  await s.f.wait("stopped", taskId);
  const paused = await s.run();
  assert.equal(paused.reason, "queue_paused");
  const result = await s.f.conversation(taskId);
  assert.equal(result.turns.length, 1);
  assert.equal(result.queue[0]?.paused, true);
  await s.f.send({ type: "remove_queued", commandId: "remove", taskId, queueId: paused.runId });
  assert.equal((await s.runs())[0]?.reason, "queue_removed");
});

test("检查条件限时、限制合并输出、只用退出码，不拼接目录、标题或内容", async (t) => {
  const root = temporary(t).root;
  const win = process.platform === "win32";
  const runner = conditions({ milliseconds: 3000, bytes: 4 });
  const signal = new AbortController().signal;
  assert.equal(await runner.run(root, "exit 0", signal), "passed");
  assert.equal(await runner.run(root, "exit 7", signal), "unmet");
  assert.equal(await runner.run(root, "echo 12345678", signal), "overflow");
  const short = conditions({ milliseconds: 100, bytes: 4096 });
  assert.equal(
    await short.run(root, win ? "ping 127.0.0.1 -n 5 >nul" : "sleep 5", signal),
    "timeout",
  );
  assert.equal(await runner.run(root, "exit 0", AbortSignal.abort()), "interrupted");
  const s = await setup(t, { turns: [] }, { condition: "exit 1" });
  assert.equal((await s.run()).reason, "condition_unmet");
  assert.equal(((await s.f.send({ type: "tasks" })) as { tasks: unknown[] }).tasks.length, 0);
  const folder = await realpath(s.f.projectDir);
  await rename(folder, `${folder}-original`);
  await mkdir(folder);
  assert.equal((await s.run()).reason, "condition_changed");
});

test("条件脚本执行前先落盘，丢失结果时重启只标中断，改过脚本也不继承旧授权", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  let bytes = "";
  let path = "";
  f.options.condition = {
    folderId: async () => "same",
    async run() {
      calls++;
      bytes = await readFile(path, "utf8");
      return "passed";
    },
  };
  const { scheduleId } = await f.save({ condition: "check" });
  path = join(f.dir, `${scheduleId}.json`);
  await f.clock.jump(start + 5 * minute);
  assert.equal(calls, 1);
  assert.equal(f.engine.commands.size, 1);
  assert.equal(JSON.parse(bytes).runs[0].reason, "checking");
  const interrupted = JSON.parse(bytes);
  interrupted.schedule.condition = "changed";
  await writeFile(path, JSON.stringify(interrupted));
  await f.restart();
  assert.equal((await f.runs(scheduleId))[0]?.reason, "condition_interrupted");
  await f.clock.jump(start + 10 * minute);
  assert.equal((await f.runs(scheduleId))[0]?.reason, "condition_changed");
  assert.equal(calls, 1);
  assert.equal(f.engine.commands.size, 1);
});
