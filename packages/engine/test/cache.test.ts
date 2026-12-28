import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { acpFactory } from "@olivercode/agents";
import { AppSettings, cacheWindow, type Task, Turn } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { due } from "../src/idle.ts";
import { fixture, temporary } from "./fixture.ts";

const minute = 60_000;
const task = {
  taskId: "t",
  turnId: "r",
  state: "completed",
  commands: [{ name: "compact" }],
  sessionId: "s",
  permission: "ask",
  box: "active",
} as Task;
const turn = Turn.parse({
  taskId: "t",
  turnId: "r",
  state: "completed",
  sessionId: "s",
  startedAt: 0,
  endedAt: 500,
  skipped: [],
  undone: false,
  cache: { warm: true, missed: false },
});
test("默认不提醒，5 分钟和 1 小时按实际时长分开，睡眠过期不再自动花额度", () => {
  const defaults = AppSettings.parse({});
  assert.equal(defaults.cachePolicy, "off");
  assert.equal(defaults.compactAfterSchedule, false);
  assert.equal(cacheWindow(turn, "unknown", "remind")?.alertAt, 4 * minute);
  assert.equal(cacheWindow(turn, undefined, "remind"), undefined);
  assert.equal(due(task, turn, "5m", defaults, 4 * minute), false);
  const five = AppSettings.parse({ cachePolicy: "auto5m" });
  const hour = AppSettings.parse({ cachePolicy: "auto1h" });
  assert.ok(due(task, turn, "unknown", five, 4 * minute));
  assert.ok(!due(task, turn, "1h", five, 4 * minute));
  assert.ok(!due(task, turn, "5m", five, 5 * minute));
  assert.ok(!due(task, turn, "1h", hour, 53 * minute));
  assert.ok(due(task, turn, "1h", hour, 54 * minute));
  assert.ok(!due(task, turn, "1h", hour, 61 * minute));
  assert.ok(!due({ ...task, pending: "x" }, turn, "1h", hour, 54 * minute));
  assert.ok(!due({ ...task, commands: [] }, turn, "1h", hour, 54 * minute));
  assert.ok(!due(task, { ...turn, cache: undefined }, "1h", hour, 54 * minute));
});
test("同会话上一轮命中，本轮明确为零才提醒，缺失计数保持未知", async (t) => {
  const temp = temporary(t);
  const peer = acpFactory({
    id: "test",
    command: process.execPath,
    args: [fileURLToPath(new URL("./usage-peer.ts", import.meta.url))],
    env: { HOME: temp.root, USERPROFILE: temp.root, ELECTRON_RUN_AS_NODE: "1" },
  });
  const f = await fixture(t, { turns: [] }, 1, temp, { agents: new Map([["test", peer]]) });
  await f.trust();
  await f.create();
  assert.deepEqual((await f.wait("completed")).turns.at(-1)?.cache, { warm: true, missed: false });
  await f.send({ type: "send", taskId: "t", text: "cold", commandId: "cold" });
  assert.deepEqual((await f.wait("completed")).turns.at(-1)?.cache, { warm: false, missed: true });
  await f.send({ type: "send", taskId: "t", text: "warm", commandId: "warm" });
  await f.wait("completed");
  await f.send({ type: "send", taskId: "t", text: "unknown", commandId: "unknown" });
  assert.equal((await f.wait("completed")).turns.at(-1)?.cache, undefined);
});
test("只为定时续聊精简一次，普通回复和新会话不自动精简", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const prefs = AppSettings.parse({ compactAfterSchedule: true });
  const f = await fixture(t, { compact: true, turns: [[], [], []] }, 1, undefined, {
    idleCompaction: () => "off",
    appSettings: () => prefs,
  });
  await f.trust();
  await f.create();
  const first = await f.wait("completed");
  t.mock.timers.tick(15000);
  assert.equal((await f.conversation()).turns.length, 1);
  await f.send({
    type: "send",
    commandId: "scheduled",
    taskId: "t",
    text: "定时续聊",
    scheduled: {
      scheduleId: "clock",
      runId: "run",
      projectDir: first.task.projectDir,
      agentId: "test",
      permission: "ask",
      fresh: false,
      quiet: false,
    },
  });
  const second = await f.wait("completed");
  assert.ok(second.turns.at(-1)?.scheduledContinuation);
  t.mock.timers.tick(15000);
  assert.equal((await f.conversation()).turns.length, 3);
  const third = await f.wait("completed");
  assert.equal(third.task.sessionId, first.task.sessionId);
  assert.ok(trace(f.agentDir).includes(`compact ${first.task.sessionId}`));
  t.mock.timers.tick(5 * minute);
  assert.equal((await f.conversation()).turns.length, 3);
});
