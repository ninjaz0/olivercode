import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, effectiveSettings } from "@olivercode/contracts";
import { inherit, settingsPatch } from "./model.ts";

test("按层修改和恢复，不丢其他项目、副本策略和上级设置", () => {
  const s = AppSettings.parse({
    newTask: { agentId: "a", modelId: "m", permission: "ask" },
    copies: { projects: { "D:\\A": { place: "copy", cleanup: { removeAfterDays: 30 } } } },
    projectSettings: { "/other": { permission: "edit" } },
  });
  const scope = { dir: "d:/a" };
  const p = AppSettings.parse({
    ...s,
    ...settingsPatch(s, scope, {
      agentId: "b",
      modelId: null,
      permission: "edit",
      noticePolicy: "needed",
    }),
  });
  const t = { ...scope, taskId: "t" };
  const x = AppSettings.parse({
    ...p,
    ...settingsPatch(p, t, {
      place: "folder",
      agentId: "c",
      permission: "all",
      prepareCommand: "setup",
    }),
  });
  assert.equal(effectiveSettings(x, "d:/a", "t").permission, "all");
  assert.equal(effectiveSettings(x, "/other", "t").prepareCommand, "");
  const y = AppSettings.parse({ ...x, ...settingsPatch(x, t, inherit("permission")) });
  assert.equal(effectiveSettings(y, "D:\\A", "t").sources.permission, "project");
  assert.equal(effectiveSettings(y, "D:\\A", "t").sources.place, "task");
  const z = AppSettings.parse({ ...y, ...settingsPatch(y, t) });
  assert.equal(effectiveSettings(z, "D:\\A", "t").modelId, undefined);
  assert.equal(effectiveSettings(z, "D:\\A", "t").cleanup.removeAfterDays, 30);
  const reset = AppSettings.parse({ ...z, ...settingsPatch(z, scope) });
  assert.deepEqual(effectiveSettings(reset, "d:/a", "t"), effectiveSettings(s));
  assert.equal(effectiveSettings(reset, "/other").permission, "edit");
});
test("全局换 AI 清除旧选项，调权限不丢其他配置", () => {
  const s = AppSettings.parse({ newTask: { agentId: "a", modelId: "m", options: { x: true } } });
  const p = settingsPatch(s, {}, { permission: "edit" });
  assert.deepEqual(p.newTask, { ...s.newTask, permission: "edit" });
  assert.deepEqual(settingsPatch(s, {}, { agentId: "b", modelId: null }).newTask?.options, {});
});
