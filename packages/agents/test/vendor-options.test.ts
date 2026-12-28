import assert from "node:assert/strict";
import test from "node:test";
import { claude } from "../src/config.ts";
import { claudeSession } from "../src/vendors/claude.ts";
import { vendorCommands, vendorOptions } from "../src/vendors/options.ts";

test("Claude 工具和技能只加限制，Chrome 只在执行模式开启，保留只读约束", () => {
  const settings = {
    chrome: true,
    disabledSkills: ["部署", "plugin:publish"],
    disabledTools: ["Bash"],
  };
  const read = claudeSession(claude("fake").modes?.readOnlyMeta, settings).claudeCode.options;
  assert.deepEqual(read.disallowedTools, ["Bash"]);
  assert.deepEqual(read.settings.skillOverrides, { 部署: "off", "plugin:publish": "off" });
  assert.equal(read.extraArgs, undefined);
  assert.equal(Reflect.get(read, "strictMcpConfig"), true);
  assert.deepEqual(Reflect.get(read, "tools"), ["Read", "Glob", "Grep"]);
  assert.equal(Reflect.get(read.settings, "disableAllHooks"), true);
  assert.deepEqual(claudeSession(undefined, settings, true).claudeCode.options.extraArgs, {
    chrome: null,
  });
  assert.equal(claudeSession(undefined, settings, false).claudeCode.options.extraArgs, undefined);
});

test("Copilot 只有当前会话声明 init 才补项目提示开关，服务与工具分别停用", () => {
  const cmd = [{ name: "init", description: "test" }];
  assert.equal(vendorCommands("copilot", cmd)[1]?.name, "init suppress");
  assert.deepEqual(vendorCommands("copilot", []), []);
  assert.deepEqual(vendorCommands("claude", cmd), cmd);
  assert.deepEqual(
    vendorOptions("copilot", {
      disabledServers: ["browser-use"],
      disabledTools: ["bash", "view"],
      agent: "review",
    }).args,
    ["--excluded-tools=bash,view", "--disable-mcp-server=browser-use", "--agent=review"],
  );
});

test("Kiro 区分 CLI 版本，不把助手名当成任意参数或路径", () => {
  assert.deepEqual(vendorOptions("kiro", { agent: "docs" }, "2.36.1").args, [
    "--agent-engine=v2",
    "--agent",
    "docs",
  ]);
  assert.deepEqual(vendorOptions("kiro", { agent: "docs" }, "3.5.0"), {
    args: ["--agent-engine=v3"],
    kiroMode: "docs",
  });
  assert.throws(() => vendorOptions("kiro", { agent: "--allow-all" }));
  assert.throws(() => vendorOptions("kiro", { agent: "../config" }));
  assert.throws(() => vendorOptions("codex", { disabledSkills: ["one"] }));
});
