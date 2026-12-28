/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { type Cadence, ScheduleDraft, Tool, upcomingTimes } from "@olivercode/contracts";
import { currentRoute, go } from "../../app/route.ts";
import { schedulesMock } from "../../mock/schedules.ts";
import {
  cadenceOf,
  dateLabel,
  filled,
  label,
  openFromTool,
  prefillFor,
  timeFields,
  titleOf,
} from "./model.ts";
import { duration, historyLine, text } from "./text.ts";

const now = +new Date(2028, 0, 30, 9);

test("历史显示每次的结果、等待内容和耗时，跳过、错过和回拨时不虚报时长", () => {
  const done = {
    scheduleId: "s",
    runId: "r",
    manual: false,
    dueAt: now,
    startedAt: now,
    endedAt: now + 64000,
    state: "done",
    note: "汇总了 23 单",
  } as const;
  assert.equal(historyLine(done), "汇总了 23 单");
  assert.equal(duration(done), "1 分 04 秒");
  assert.equal(duration({ ...done, endedAt: now + 38000 }), "38 秒");
  assert.equal(duration({ ...done, endedAt: now + 3661000 }), "1 小时 01 分 01 秒");
  assert.equal(duration({ ...done, endedAt: now - 30000 }), "");
  const skipped = { ...done, state: "skipped", reason: "task_busy", note: undefined } as const;
  assert.equal(historyLine(skipped), "没做，上一次还没做完");
  assert.equal(duration(skipped), "");
  assert.match(historyLine({ ...skipped, state: "missed" }), /软件没开着/);
  assert.match(
    historyLine({ ...skipped, state: "failed", reason: "folder_missing" }),
    /找不到文件夹/,
  );
  assert.match(
    historyLine({
      ...skipped,
      state: "waiting",
      reason: "awaiting_approval",
      note: "改 汇总.xlsx",
    }),
    /等你同意.*汇总\.xlsx/,
  );
});

test("改时间立即重算，五种设置可往返，没选星期和不合法的日期不能保存", () => {
  for (const value of [
    { kind: "daily", time: "13:00" },
    { kind: "weekly", time: "03:57", days: [1, 4] },
    { kind: "monthly", time: "00:00", day: 31 },
    { kind: "every", minutes: 5 },
    { kind: "once", at: now + 60000 },
  ] satisfies Cadence[]) {
    const cadence = cadenceOf(timeFields(value, now), now);
    assert.deepEqual(cadence, value);
    assert.ok(typeof cadence !== "string");
    assert.equal(upcomingTimes(cadence, now).length, value.kind === "once" ? 1 : 3);
  }
  const fields = timeFields(undefined, now);
  assert.equal(cadenceOf({ ...fields, kind: "weekly", days: [] }, now), text.chooseDay);
  assert.equal(cadenceOf({ ...fields, kind: "monthly", day: "32" }, now), text.monthRange);
  assert.equal(cadenceOf({ ...fields, kind: "once", date: "2028-02-30" }, now), text.future);
  assert.equal(cadenceOf({ ...fields, kind: "every", minutes: "4" }, now), text.range);
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
  assert.equal(dateLabel(+new Date(2028, 0, 20), now, clock, "last"), "1 月 20 日");
});

test("从工具页带来的填空只归这一次编辑，保留文件、开关和未改过的默认值", () => {
  const tool = Tool.parse({
    toolId: "demo",
    source: "builtin",
    manifest: {
      version: 1,
      category: "office",
      name: "订单",
      prompts: ["把{订单表}的前{几名}列出来{备注}"],
      blanks: [
        { name: "订单表", type: "file" },
        { name: "几名", type: "text", value: "10" },
        { name: "备注", type: "switch", value: "true" },
      ],
      defaults: { permission: "all" },
    },
    files: [],
    pinned: false,
    uses: 0,
    updatedAt: 1,
  });
  const values = { 订单表: "D:\\账单\\昨天.xlsx", 备注: false };
  openFromTool(tool.toolId, { values, agentId: "fake", projectDir: "D:\\账单" });
  values.订单表 = "其他.xlsx";
  const route = currentRoute();
  assert.deepEqual(route, { page: "auto", toolId: "demo" });
  const from = prefillFor(route);
  assert.ok(from);
  assert.equal(from.agentId, "fake");
  assert.deepEqual(filled(tool, from.values), {
    订单表: "D:\\账单\\昨天.xlsx",
    几名: "10",
    备注: false,
  });
  assert.equal(prefillFor({ ...route }), undefined);
  go({ page: "new" });
});

test("模拟服务保留自动标题、开关和删除撤销，展示文本去掉方向控制符", async () => {
  const api = schedulesMock();
  const events: string[] = [];
  const off = api.subscribe((event) => events.push(event.type));
  const title = "<img onerror=alert(1)>\u202e账单";
  const schedule = ScheduleDraft.parse({
    work: { kind: "text", text: `${title}\r\n详细要求` },
    projectDir: "D:\\账单",
    agentId: "fake",
    cadence: { kind: "weekly", days: [7], time: "08:30" },
  });
  const job = await api.save({ schedule });
  assert.equal(job.title, title);
  assert.equal(job.permission, "ask");
  assert.equal(titleOf(job), undefined);
  assert.equal(label(job.title), "<img onerror=alert(1)> 账单");
  const { scheduleId } = job;
  await api.setEnabled({ scheduleId, enabled: false });
  const undo = await api.remove({ scheduleId });
  assert.equal((await api.restore(undo)).enabled, false);
  await assert.rejects(api.restore(undo), /not_found/);
  assert.deepEqual(events, ["schedule", "schedule", "removed", "schedule"]);
  off();
});
