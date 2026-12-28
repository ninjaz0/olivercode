import assert from "node:assert/strict";
import { test } from "node:test";
import { claude, codex } from "../src/config.ts";
import { killPlan, launchPlan } from "../src/process.ts";

test("pinned adapters require manual permissions and supported sign-in methods", () => {
  const cli = "C:\\新 文件夹\\tool.exe";
  const { failures: codexErrors, ...first } = codex(cli);
  assert.equal(codexErrors?.field, "codexErrorInfo");
  assert.deepEqual(first, {
    id: "codex",
    mcp: true,
    command: "codex-acp",
    adapterVersion: "2.18.0",
    minimumCliVersion: "0.166.0",
    env: { CODEX_PATH: cli, INITIAL_AGENT_MODE: "read-only" },
    modes: {
      do: { mode: "read-only", collaboration_mode: "default" },
      plan: { mode: "read-only", collaboration_mode: "plan" },
      readOnly: { mode: "read-only", collaboration_mode: "default" },
      exit: { allow: ["implement_plan"], reject: "revise_plan" },
    },
    loginMethods: ["chat-gpt"],
  });
  const { failures: claudeErrors, ...second } = claude(cli);
  assert.equal(claudeErrors?.field, "errorKind");
  assert.deepEqual(second, {
    id: "claude",
    mcp: true,
    command: "claude-agent-acp",
    adapterVersion: "0.120.1",
    nativeSuggestions: true,
    minimumCliVersion: "2.1.327",
    env: { CLAUDE_CODE_EXECUTABLE: cli },
    modes: {
      textOnlyMeta: {
        claudeCode: {
          options: {
            tools: [],
            settingSources: [],
            skills: [],
            strictMcpConfig: true,
            allowDangerouslySkipPermissions: false,
            settings: { disableAllHooks: true, useAutoModeDuringPlan: false },
          },
        },
      },
      do: { mode: "default" },
      plan: { mode: "plan" },
      readOnly: { mode: "plan" },
      readOnlyMeta: {
        claudeCode: {
          options: {
            tools: ["Read", "Glob", "Grep"],
            settingSources: [],
            skills: [],
            strictMcpConfig: true,
            allowDangerouslySkipPermissions: false,
            settings: { disableAllHooks: true, useAutoModeDuringPlan: false },
          },
        },
      },
      exit: {
        allow: [
          "exit-plan-default",
          "exit-plan-auto",
          "exit-plan-accept-edits",
          "exit-plan-bypass",
        ],
        reject: "reject",
        interrupts: true,
      },
    },
  });
});
test("the Windows command interpreter is confined to batch launchers", () => {
  const args = ["空 格", 'a"b', "C:\\tail\\", "a&b"];
  const exe = launchPlan("C:\\a b.exe", args, "win32");
  assert.deepEqual(exe.args, args);
  assert.equal(exe.windowsVerbatimArguments, false);
  const batch = launchPlan("C:\\a b.cmd", args, "win32");
  assert.match(batch.file, /cmd.exe$/);
  assert.equal(batch.windowsVerbatimArguments, true);
  assert.deepEqual(batch.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"]);
  assert.ok(batch.args[4]?.startsWith('""C:\\a b.cmd" '));
  assert.ok(batch.args[4]?.includes("a^&b"));
  assert.ok(batch.args[4]?.includes('a\\^"b'));
  assert.throws(() => launchPlan("foo.cmd", ["%path%"], "win32"));
  assert.equal(launchPlan("/path with spaces", args, "darwin").detached, true);
  assert.deepEqual(killPlan(123, "darwin"), { group: -123 });
  assert.deepEqual(killPlan(123, "win32").args, ["/PID", "123", "/T", "/F"]);
  assert.throws(() => killPlan(0, "darwin"));
});

test("native launcher round-trips literal arguments without invoking a project shell", async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { startChild } = await import("../src/process.ts");
  const cwd = mkdtempSync(join(tmpdir(), "launcher-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const script = join(cwd, "脚本 文件.cjs");
  writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
  const args = ["中文 空格", "a&b", "end\\", 'with"quote'];
  const commands = [process.execPath];
  if (process.platform === "win32") {
    const wrapper = join(cwd, "包装 文件.cmd");
    writeFileSync(wrapper, '@echo off\r\n"%TEST_RUNTIME%" %*\r\n');
    commands.push(wrapper);
  }
  for (const command of commands) {
    const child = startChild(
      { id: "test", command, args: [script, ...args], env: { TEST_RUNTIME: process.execPath } },
      cwd,
    );
    child.stdin.end();
    let data = "";
    child.stdout.setEncoding("utf8").on("data", (text) => {
      data += text;
    });
    const exit = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    assert.equal(exit, 0);
    assert.deepEqual(JSON.parse(data), args);
  }
});

test("a missing launcher returns a status error without exposing its path", async (t) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { acpFactory } = await import("../src/index.ts");
  const dir = mkdtempSync(join(tmpdir(), "missing-"));
  const agent = acpFactory({ id: "missing", command: join(dir, "absent.exe") })(dir, () => {});
  t.after(async () => {
    await agent.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await assert.rejects(agent.status(), { message: "not_installed" });
});
