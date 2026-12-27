import assert from "node:assert/strict";
import { test } from "node:test";
import { claude, codex } from "../src/config.ts";
import { killPlan, launchPlan } from "../src/process.ts";

test("pinned launch metadata only points at the chosen CLI", () => {
  const cli = "C:\\新 文件夹\\tool.exe";
  assert.deepEqual(codex(cli), {
    id: "codex",
    command: "codex-acp",
    adapterVersion: "2.18.0",
    minimumCliVersion: "0.166.0",
    env: { CODEX_PATH: cli },
  });
  assert.deepEqual(claude(cli), {
    id: "claude",
    command: "claude-agent-acp",
    adapterVersion: "0.120.1",
    minimumCliVersion: "2.1.327",
    env: { CLAUDE_CODE_EXECUTABLE: cli },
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
