import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, noticeMode } from "@olivercode/contracts";
import { noticeQueue } from "../src/notices.ts";

test("旧设置保留含义，四种事件独立选择声音与弹窗", () => {
  const { notify } = AppSettings.parse({ notify: { failed: false, sound: true } });
  assert.equal(noticeMode(notify, "failed"), "off");
  assert.equal(noticeMode(notify, "waiting"), "both");
  const modes = { waiting: "sound", finished: "show", failed: "both", quota: "off" } as const;
  const settings = AppSettings.parse({ notify: { ...notify, modes } });
  for (const key of ["waiting", "finished", "failed", "quota"] as const)
    assert.equal(noticeMode(settings.notify, key), modes[key]);
});
test("同任务短时间内只弹最新一条，删除或关闭后不弹", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const received: string[] = [];
  const q = noticeQueue((note) => received.push(note.body));
  const event = {
    taskId: "t",
    kind: "waiting" as const,
    title: "标题",
    action: "打开",
    body: "等确认",
  };
  q.push(event);
  q.push({ ...event, taskId: "other", body: "其他" });
  t.mock.timers.tick(300);
  q.push({ ...event, body: "等回答" });
  q.push({ ...event, taskId: "gone" });
  q.cancel("gone");
  t.mock.timers.tick(600);
  assert.deepEqual(received, ["等回答", "其他"]);
  q.push(event);
  q.clear();
  t.mock.timers.tick(1000);
  assert.equal(received.length, 2);
});
