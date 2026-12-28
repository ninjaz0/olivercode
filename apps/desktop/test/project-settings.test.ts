import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, Task } from "@olivercode/contracts";
import { allowsNotice } from "../src/activity.ts";

test("只提醒需要处理的任务，最终仍服从事件开关和任务静音", () => {
  const task = Task.parse({
    taskId: "t",
    turnId: "r",
    agentId: "test",
    projectDir: "root",
    workDir: "root",
    state: "completed",
    quota: { kind: "unknown" },
    createdAt: 0,
    updatedAt: 0,
  });
  const s = AppSettings.parse({
    projectSettings: { root: { noticePolicy: "needed" } },
    notify: { modes: { quota: "show", failed: "off" } },
  });
  assert.ok(!allowsNotice(task, s));
  assert.ok(!allowsNotice({ ...task, state: "quota_exhausted", autoResume: true }, s));
  assert.ok(allowsNotice({ ...task, state: "awaiting_answer" }, s));
  assert.ok(allowsNotice({ ...task, state: "awaiting_approval" }, s));
  assert.ok(!allowsNotice({ ...task, state: "failed" }, s));
  assert.ok(allowsNotice({ ...task, state: "quota_exhausted" }, s));
  assert.ok(!allowsNotice({ ...task, state: "quota_exhausted" }, { ...s, autoResumeQuota: true }));
  assert.ok(
    !allowsNotice(
      { ...task, state: "awaiting_approval" },
      { ...s, taskSettings: { t: { projectDir: "root", noticePolicy: "off" } } },
    ),
  );
});
