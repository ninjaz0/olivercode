import assert from "node:assert/strict";
import { test } from "node:test";
import { Cadence, Schedule, scheduleTime, upcomingTimes } from "@olivercode/contracts";
import { cursor, dueTimes } from "../src/timing.ts";

const local = (month: number, d: number, h = 0, m = 0) => +new Date(2028, month - 1, d, h, m);
const monthly = Cadence.parse({ kind: "monthly", day: 30, time: "08:30" });
function schedule(cadence: Cadence, nextAt: number) {
  return Schedule.parse({
    scheduleId: "s",
    title: "测试",
    cadence,
    nextAt,
    projectDir: "x",
    agentId: "a",
    work: { kind: "text", text: "工作" },
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
  });
}

test("月末取最后一天，跨闰月后回到原日期，周一是 1，周日是 7", () => {
  assert.deepEqual(upcomingTimes(monthly, local(1, 30, 8, 30)), [
    local(2, 29, 8, 30),
    local(3, 30, 8, 30),
    local(4, 30, 8, 30),
  ]);
  const times = dueTimes(schedule(monthly, local(1, 30, 8, 30)), undefined, local(3, 15));
  assert.deepEqual(times.due, [local(2, 29, 8, 30), local(1, 30, 8, 30)]);
  assert.equal(times.nextAt, local(3, 30, 8, 30));
  assert.deepEqual(upcomingTimes({ kind: "weekly", days: [7, 1, 1], time: "00:00" }, local(1, 1)), [
    local(1, 2),
    local(1, 3),
    local(1, 9),
  ]);
  assert.deepEqual(upcomingTimes({ kind: "once", at: 1000 }, 1000), []);
  assert.deepEqual(upcomingTimes({ kind: "once", at: 1000 }, 999), [1000]);
});

test("长时间关机只计算保留的 200 条，间隔不随启动时间漂移", () => {
  const every = { kind: "every", minutes: 5 } as const;
  const now = 300000 * 2_000_000 + 55;
  const times = dueTimes(schedule(every, 20), undefined, now);
  assert.equal(times.due.length, 200);
  assert.equal(times.due[0], now - 35);
  assert.equal(times.nextAt, now - 35 + 300000);
});

test("进程内模拟夏令时、跨时区和回拨，日历时间不跳日或重复", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "America/New_York";
  const spring = { kind: "daily", time: "02:30" } as const;
  assert.deepEqual(upcomingTimes(spring, local(3, 11, 4)), [
    local(3, 12, 3, 30),
    local(3, 13, 2, 30),
    local(3, 14, 2, 30),
  ]);
  const fall = { kind: "daily", time: "01:30" } as const;
  const first = Date.parse("2028-11-05T01:30:00-04:00");
  assert.equal(scheduleTime(fall, first - 1), first);
  assert.equal(scheduleTime(fall, first), local(11, 6, 1, 30));
  assert.deepEqual(dueTimes(schedule(fall, first), undefined, first + 3600000).due, [first]);
  const next = local(11, 6, 1, 30);
  const job = schedule(fall, next);
  const { day } = cursor(fall, next);
  process.env.TZ = "Asia/Shanghai";
  assert.equal(dueTimes(job, day, local(11, 5)).nextAt, local(11, 6, 1, 30));
  assert.deepEqual(dueTimes(job, day, local(11, 6, 2)).due, [local(11, 6, 1, 30)]);
  process.env.TZ = "America/Los_Angeles";
  assert.deepEqual(dueTimes(job, day, first).due, []);
});

test("跨国际日期变更线，重新换算的明天不能重用已处理的时刻", (t) => {
  const old = process.env.TZ;
  t.after(() => {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  });
  process.env.TZ = "Pacific/Honolulu";
  const cadence = { kind: "daily", time: "09:00" } as const;
  const last = local(1, 2, 9);
  const next = local(1, 3, 9);
  const { day } = cursor(cadence, next);
  process.env.TZ = "Pacific/Kiritimati";
  const result = dueTimes(schedule(cadence, next), day, last + 60000, last);
  assert.deepEqual(result.due, []);
  assert.equal(result.nextAt, local(1, 4, 9));
});
