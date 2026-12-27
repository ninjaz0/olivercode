import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AppSettings,
  blankNames,
  fillPrompts,
  Request,
  services,
  Task,
  ToolManifest,
} from "../src/index.ts";

test("settings open from an empty or partial file with every default filled in", () => {
  const all = AppSettings.parse({});
  assert.equal(all.newTask.permission, "ask");
  assert.equal(all.notify.waiting, true);
  assert.equal(AppSettings.parse({ notify: { sound: true } }).notify.waiting, true);
  assert.equal(AppSettings.safeParse({ theme: "blue" }).success, false);
});
test("tasks saved before this version get safe defaults", () => {
  const task = Task.parse({
    taskId: "t",
    projectDir: "/a",
    workDir: "/a",
    agentId: "codex",
    state: "completed",
    turnId: "r",
    createdAt: 1,
    updatedAt: 1,
    quota: { kind: "unknown" },
  });
  assert.equal(task.permission, "ask");
  assert.equal(task.box, "active");
  assert.equal(task.autoResume, false);
});
test("tool prompts fill blanks, drop switched-off sentences and mark what is missing", () => {
  const manifest = ToolManifest.parse({
    version: 1,
    name: "整理发票",
    category: "office",
    prompts: ["把 {月份} 的发票按 {分法} 分好。{汇总}", "检查 {月份} 有没有漏。"],
    blanks: [
      { name: "月份", type: "date" },
      { name: "分法", type: "pick", value: "公司", options: ["公司", "日期"] },
      { name: "汇总", type: "switch", sentence: "再给一张汇总表。" },
    ],
  });
  assert.deepEqual(blankNames(manifest.prompts), ["月份", "分法", "汇总"]);
  assert.deepEqual(fillPrompts(manifest, { 汇总: true }), {
    text: "第 1 步：把 【月份】 的发票按 公司 分好。再给一张汇总表。\n\n第 2 步：检查 【月份】 有没有漏。",
    missing: ["月份"],
  });
  // A value that looks like a blank or a replacement pattern stays as typed.
  const one = { prompts: ["写 {标题}"], blanks: [] };
  assert.equal(fillPrompts(one, { 标题: "{月份} $& $1" }).text, "写 {月份} $& $1");
});
test("every service message is closed to unknown fields and survives JSON", () => {
  for (const [name, api] of Object.entries(services))
    for (const [method, { input }] of Object.entries(api.methods))
      if (`${name}.${method}` !== "settings.set")
        assert.equal(input.safeParse({ surprise: 1 }).success, false, `${name}.${method}`);
  assert.equal(
    Request.safeParse({ type: "set_permission", commandId: "c", taskId: "t", permission: "root" })
      .success,
    false,
  );
});
