import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, effectiveSettings } from "../src/index.ts";

test("按项继承本机设置，保留明确关闭的值，任务换项目后不带过去", () => {
  const settings = AppSettings.parse({
    newTask: { agentId: "a", modelId: "a-model" },
    resumeAfterRestart: true,
    projectSettings: {
      "C:\\Orders": { agentId: "b", permission: "edit", prepareCommand: "build" },
    },
    copies: { projects: { "C:\\Orders": { place: "copy", cleanup: { removeAfterDays: 7 } } } },
    taskSettings: {
      t: {
        projectDir: "C:/orders",
        permission: "ask",
        prepareCommand: "",
        resumeAfterRestart: false,
      },
    },
  });
  const t = effectiveSettings(settings, "C:/orders/", "t");
  assert.equal(t.permission, "ask");
  assert.equal(t.sources.permission, "task");
  assert.equal(t.place, "copy");
  assert.equal(t.cleanup.removeAfterDays, 7);
  assert.equal(t.sources.place, "project");
  assert.equal(t.responseMode, "stream");
  assert.equal(t.sources.responseMode, "global");
  assert.equal(t.prepareCommand, "");
  assert.equal(t.resumeAfterRestart, false);
  assert.equal(t.modelId, undefined);
  assert.equal(effectiveSettings(settings, "C:/orders").permission, "edit");
  assert.equal(effectiveSettings(settings, "D:/orders", "t").modelId, "a-model");
  assert.equal(effectiveSettings(settings, "D:/orders", "t").sources.permission, "global");
});
test("项目建议不生效，大小写不同的 POSIX 路径不混用", () => {
  const settings = AppSettings.parse({
    projectSettings: { "/A": { permission: "all", prepareCommand: "x" } },
    advice: { permission: "all", prepareCommand: "x" },
  });
  const actual = effectiveSettings(settings, "/a", "constructor");
  assert.equal(actual.permission, "ask");
  assert.equal(actual.prepareCommand, "");
  assert.equal(actual.place, "folder");
  assert.equal(settings.showTabs, false);
});
