import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { HealthApi, HealthSettings, recommendedTasks } from "@olivercode/contracts";
import { fixture } from "../../engine/test/fixture.ts";
import { type Check, taskReadings } from "../src/activity.ts";
import { createHealth } from "../src/index.ts";

test("建议并发随内存容量变化，设置缺省跟随电脑，不能绕过范围", () => {
  assert.deepEqual(
    [1, 4, 6, 7.8, 8, 12, 15.7, 16, 24, 64].map((gib) => recommendedTasks(gib * 1024 ** 3)),
    [1, 1, 1, 2, 2, 3, 4, 4, 6, 6],
  );
  assert.equal(HealthSettings.parse({}).parallel, 0);
  for (const parallel of [-1, 1.5, 7]) assert.ok(!HealthSettings.safeParse({ parallel }).success);
});

test("任务包含子进程，同一检查仅算一次，不把无关或已经替换的进程交给界面", async () => {
  const checkId = randomUUID();
  const check: Check = {
    kind: "action",
    checkId,
    taskId: "a",
    title: "检查图纸",
    pid: 205,
    async stop() {
      assert.fail();
    },
  };
  const task = { taskId: "a", turnId: "current", pid: 202 };
  const unknown = { taskId: "b", turnId: "no-data", pid: 206 };
  const stale = { taskId: "c", turnId: "old", pid: 207 };
  const list = [task, unknown, check, stale];
  const rows = await taskReadings(
    () => list,
    async (roots) => {
      assert.deepEqual(roots, [202, 206, 205, 207]);
      list[3] = { ...stale, turnId: "new" };
      return [
        { pid: 202, parent: 1, memory: 100, cpu: 3 },
        { pid: 203, parent: 202, memory: 110, cpu: 4 },
        { pid: 204, parent: 203, memory: 120, cpu: 5 },
        { pid: 205, parent: 202, memory: 200 },
        { pid: 209, parent: 205, memory: 700 },
        { pid: 207, parent: 1, memory: 4096 },
        { pid: 210, parent: 1, memory: 9999 },
      ];
    },
  );
  assert.deepEqual(rows, [
    { kind: "action", checkId, taskId: "a", title: "检查图纸", memory: 900, children: 1 },
    { taskId: "a", turnId: "current", memory: 330, cpu: 12, children: 2 },
    { taskId: "b", turnId: "no-data" },
  ]);
  assert.deepEqual(HealthApi.methods.tasks.output.parse(rows), rows);
  assert.deepEqual(
    await taskReadings(
      () => [task],
      async () => {
        throw new Error("unavailable");
      },
    ),
    [{ taskId: "a", turnId: "current" }],
  );
});

test("真的向系统读一次，子进程的内存算进来", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},500)"], { stdio: "ignore" });
  t.after(async () => {
    const closed = once(child, "close");
    child.kill();
    await closed;
  });
  await once(child, "spawn");
  const [row] = await taskReadings(() => [{ taskId: "a", turnId: "t", pid: process.pid }]);
  assert.ok((row?.memory ?? 0) > 10 * 1024 ** 2);
  assert.ok((row?.children ?? 0) >= 1);
});

test("只能停止刚才选中的检查，不能传进程号，也不能停后来复用同一进程号的工作", async (t) => {
  let stops = 0;
  const id = randomUUID();
  const check: Check = {
    pid: 202,
    kind: "inspect",
    checkId: id,
    async stop() {
      stops++;
    },
  };
  const service = createHealth({
    file: "unused",
    executable: "unused",
    worker: "unused",
    searchSql: "",
    settings: () => ({
      health: HealthSettings.parse({ preset: "off" }),
      usage: { keepDays: 0, excludedAgents: [] },
    }),
    tasks: [],
    owned: () => [],
    checks: () => [check],
    async stop() {
      assert.fail();
    },
    pruned() {},
  });
  t.after(() => service.close());
  assert.ok(!HealthApi.methods.stopCheck.input.safeParse({ checkId: id, pid: 202 }).success);
  await service.handlers.stopCheck({ checkId: id });
  check.checkId = randomUUID();
  await assert.rejects(service.handlers.stopCheck({ checkId: id }), /task_changed/);
  assert.equal(stops, 1);
});

test("临时调成一次一个时不重开或终止正在做的任务，恢复并发后唤醒排队任务", async (t) => {
  const f = await fixture(
    t,
    { turns: Array.from({ length: 4 }, () => [{ op: "question" as const }]) },
    3,
    undefined,
    { taskLimit: 2 },
  );
  for (const id of ["a", "b", "c", "d"]) {
    const dir = join(f.projectDir, "..", id);
    await mkdir(dir);
    await f.trust(dir);
    await f.create(id, dir);
    await f.wait(id === "a" || id === "b" ? "awaiting_answer" : "queued", id);
  }
  const before = f.engine.activeProcesses();
  assert.equal(before.length, 2);
  await f.engine.updateSettings({ taskLimit: 1 });
  assert.deepEqual(f.engine.activeProcesses(), before);
  await f.send({ type: "stop", taskId: "a", commandId: "stop-a" });
  assert.equal((await f.conversation("c")).task.state, "queued");
  assert.deepEqual(f.engine.activeProcesses(), before.slice(1));
  await f.send({ type: "stop", taskId: "b", commandId: "stop-b" });
  await f.wait("awaiting_answer", "c");
  assert.equal((await f.conversation("d")).task.state, "queued");
  await f.engine.updateSettings({ taskLimit: 2 });
  await f.wait("awaiting_answer", "d");
  assert.deepEqual(
    f.engine.activeProcesses().map((x) => x.taskId),
    ["c", "d"],
  );
});
test("单独的额度检查也会排队，可以取消指定的假转接器检查", async (t) => {
  const f = await fixture(t, { turns: [], hangOn: ["quota/status"] }, 3, undefined, {
    taskLimit: 1,
  });
  const inspect = (commandId: string) =>
    f.send({ type: "refresh_quota", agentId: "test", commandId });
  const first = inspect("first");
  const second = inspect("second");
  await t.waitFor(() => assert.equal(f.engine.activeChecks().length, 1));
  const a = f.engine.activeChecks()[0];
  assert.ok(a);
  assert.equal(a.kind, "quota");
  await a.stop();
  const receipt = await first;
  assert.ok(receipt.type === "receipt" && receipt.status === "failed");
  await t.waitFor(() => assert.equal(f.engine.activeChecks().length, 1));
  const b = f.engine.activeChecks()[0];
  assert.ok(b);
  assert.notEqual(b.checkId, a.checkId);
  await b.stop();
  const final = await second;
  assert.ok(final.type === "receipt" && final.status === "failed");
  assert.equal(f.engine.activeChecks().length, 0);
});
