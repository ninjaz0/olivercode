/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Task } from "@olivercode/contracts";
import { clock, relative, taskTime } from "./time.ts";

const local = (day: number, h = 0, m = 0) => +new Date(2026, 11, day, h, m);
const now = local(27, 12);
test("刚刚、分钟数和当天时刻按整分钟、整小时切换，不显示负数", () => {
  const ago = (seconds: number) => relative(now - seconds * 1000, "24", now);
  assert.equal(ago(-5), "刚刚");
  assert.equal(ago(59), "刚刚");
  assert.equal(ago(60), "1 分");
  assert.equal(ago(120), "2 分");
  assert.equal(ago(3599), "59 分");
  assert.equal(ago(3600), "11:00");
  assert.equal(relative(local(27, 10, 24), "24", now), "10:24");
  assert.equal(relative(local(27), "24", now), "00:00");
  assert.equal(relative(local(27, 14, 4), "12", local(27, 16)), clock(local(27, 14, 4), "12"));
  assert.match(clock(local(27, 14, 4), "12"), /下午0?2:04/);
});
test("按本地日历显示昨天、最近一周的星期和更早的月日", () => {
  const label = (day: number) => relative(local(day), "24", now);
  assert.equal(label(26), "昨天");
  assert.equal(label(25), "周五");
  assert.equal(label(22), "周二");
  assert.equal(label(21), "周一");
  assert.equal(label(20), "12 月 20 日");
  assert.equal(relative(local(31, 23), "24", local(32, 0, 1)), "昨天");
  assert.equal(relative(local(31, 23, 59), "24", local(32, 0, 1)), "2 分");
});
test("侧栏和指挥台可共用计时、普通任务时间和稍后提醒", () => {
  const task = Task.parse({
    taskId: "test",
    projectDir: "D:\\Demo",
    workDir: "D:\\Demo",
    turnId: "1",
    agentId: "demo",
    quota: { kind: "unknown" },
    state: "completed",
    createdAt: now - 120000,
    updatedAt: local(22),
  });
  assert.equal(taskTime(task, "24", now), "周二");
  const running = { ...task, state: "running" } as const;
  assert.equal(taskTime(running, "24", now), "2:00");
  assert.equal(taskTime({ ...running, startedAt: now - 63000 }, "24", now), "1:03");
  assert.equal(taskTime({ ...running, startedAt: now + 1 }, "24", now), "0:00");
  const later = { ...task, box: "snoozed" } as const;
  assert.equal(taskTime(later, "24", now), "不定时间");
  assert.equal(taskTime({ ...later, wakeOnQuota: true }, "24", now), "额度恢复时");
  assert.equal(taskTime({ ...later, wakeAt: local(28, 9) }, "24", now), "09:00");
});
