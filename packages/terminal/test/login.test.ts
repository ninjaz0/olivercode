import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { TerminalApi, type TerminalInfo } from "@olivercode/contracts";
import { processState } from "../../engine/test/process-state.ts";
import { waitFor } from "../../testing-agent/test/wait.ts";
import { createTerminals } from "../src/index.ts";
import { type LoginCommand, loginPlan } from "../src/login.ts";
import { OutputFilter } from "../src/output.ts";

const request = { terminalId: "login", agentId: "test", cols: 90, rows: 25 };
const key = { terminalId: request.terminalId };
async function fake(t: TestContext, scenario: string, batch = false) {
  const root = await mkdtemp(join(tmpdir(), "login-test-"));
  const parent = join(root, "service");
  await mkdir(parent);
  const script = join(root, "fake login.cjs");
  await copyFile(new URL("./sign-in.cjs", import.meta.url), script);
  let file = process.execPath;
  let args = [script, scenario];
  if (batch) {
    file = join(root, "模拟 登录.cmd");
    await writeFile(file, '@echo off\r\n"%FAKE_NODE%" "%FAKE_SCRIPT%" %*\r\n');
    args = [scenario];
  }
  let calls = 0,
    trust = 0;
  const service = createTerminals({
    isTrusted: () => {
      trust++;
      return false;
    },
    loginCommand(agentId) {
      calls++;
      assert.equal(agentId, "test");
      return {
        file,
        args,
        cwdParent: parent,
        env: {
          HOME: root,
          USERPROFILE: root,
          FAKE_WINDOW: "yes",
          FAKE_NODE: process.execPath,
          FAKE_SCRIPT: script,
        },
      };
    },
  });
  t.after(async () => {
    try {
      await service.close();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  const status: TerminalInfo[] = [];
  const closed: string[] = [];
  const lifecycle: string[] = [];
  let output = "";
  const seq: number[] = [];
  service.subscribe((event) => {
    const e = TerminalApi.events.parse(event);
    if (e.type === "output") {
      output += e.data;
      seq.push(e.seq);
    } else if (e.type === "closed") {
      lifecycle.push(`closed ${e.terminalId}`);
      closed.push(e.terminalId);
    } else {
      const { terminalId, loginAgentId, running } = e.terminal;
      lifecycle.push(`${running ? "start" : "exit"} ${terminalId} ${loginAgentId}`);
      status.push(e.terminal);
    }
  });
  return {
    service,
    api: service.handlers,
    parent,
    closed,
    lifecycle,
    status,
    seq,
    get output() {
      return output;
    },
    get calls() {
      return calls;
    },
    get trust() {
      return trust;
    },
  };
}

test("登录窗口只接受 AI 编号，不支持时不会打开普通 shell", async (t) => {
  for (const extra of [
    { file: "other" },
    { args: [] },
    { command: "other" },
    { projectDir: "other" },
    { env: {} },
  ])
    assert.equal(
      TerminalApi.methods.login.input.safeParse({ ...request, ...extra }).success,
      false,
    );
  for (const loginCommand of [undefined, () => undefined]) {
    const service = createTerminals({ isTrusted: () => false, loginCommand });
    t.after(() => service.close());
    await assert.rejects(service.handlers.login(request), /unsupported/);
    assert.deepEqual(await service.handlers.list({}), { terminals: [] });
  }
  const bad = createTerminals({
    isTrusted: () => false,
    loginCommand() {
      throw new Error("sample-code");
    },
  });
  t.after(() => bad.close());
  await assert.rejects(bad.handlers.login(request), { message: "terminal_start_failed" });
});

test("登录的光标查询、全屏和 HTTP、HTTPS 超链接可按任意边界分块，普通终端规则不变", () => {
  const label = "\x1b]8;id=one;https://example.invalid/auth?a=1;b=2\x1b\\打开\x1b]8;;\x07";
  const cleaned = "\x1b]8;;https://example.invalid/auth?a=1;b=2\x1b\\打开\x1b]8;;\x1b\\";
  const display = "\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l\x1b[?1h\x1b[?2004h";
  const query = "\x1b[6n\x1b[?6n";
  const source = `${display + query + label}\x1b]52;c;YQ==\x07\x1b]0;title\x07\x1b[c\x1bP$qm\x1b\\`;
  for (let split = 0; split <= source.length; split++) {
    const filter = new OutputFilter(true);
    assert.equal(
      filter.push(source.slice(0, split)) + filter.push(source.slice(split)),
      display + query + cleaned,
    );
  }
  assert.equal(new OutputFilter().push(source), `${display}打开`);
  const f = new OutputFilter(true);
  f.answeredStartupCursor();
  assert.equal(f.push("\x1b[6n\x1b[6n"), "\x1b[6n");
  const http = "\x1b]8;;http://example.invalid/step\x1b\\";
  assert.equal(f.push(http), http);
  for (const target of [
    "file:///x",
    "javascript:void(0)",
    "//example.invalid",
    "https://a@b.invalid/x",
    "https://x.invalid/a\nb",
    "https://x.invalid/\u202e",
    `https://x.invalid/${"x".repeat(9000)}`,
  ]) {
    const data = f.push(`\x1b]8;;${target}\x07visible\x1b]8;;\x1b\\`);
    assert.equal(data.replaceAll("\x1b]8;;\x1b\\", ""), "visible");
  }
});

test("Windows 登录批处理用既有转义规则，原生程序仍按参数数组启动", () => {
  const plan = loginPlan(
    { file: "C:\\测试 & 空格\\app.cmd", args: ["auth", "login", "--claudeai"] },
    "win32",
  );
  assert.ok(plan.file.toLowerCase().endsWith("\\cmd.exe"));
  assert.equal(typeof plan.args, "string");
  assert.match(String(plan.args), /^\/d \/v:off \/s \/c ""C:\\测试 & 空格\\app.cmd" /);
  assert.equal(plan.env.NoDefaultCurrentDirectoryInExePath, "1");
  assert.throws(
    () => loginPlan({ file: "C:\\test.cmd", args: ["%x%"] }, "win32"),
    /invalid_batch_argument/,
  );
  assert.throws(() => loginPlan({ file: "other", args: [] }, "win32"), /invalid_command/);
  assert.deepEqual(
    loginPlan({ file: "C:\\测试\\app.exe", args: ["auth", "login"] }, "win32").args,
    ["auth", "login"],
  );
});

for (const batch of process.platform === "win32" ? [false, true] : [false]) {
  test(`独立登录窗口在首次回放后只发实时消息，退出时移除临时目录${batch ? "（批处理）" : ""}`, async (t) => {
    const f = await fake(t, "success", batch);
    const [first, other] = await Promise.all([f.api.login(request), f.api.login({ ...request })]);
    assert.deepEqual(first, other);
    assert.equal(first.terminalId, request.terminalId);
    assert.equal(first.loginAgentId, request.agentId);
    assert.equal(first.command, undefined);
    assert.equal(dirname(first.projectDir), await realpath(f.parent));
    assert.deepEqual(await f.api.list({}), { terminals: [] });
    assert.deepEqual(await f.api.login(request), first);
    assert.equal(f.calls, 1);
    await waitFor(t, () => assert.ok(f.output.includes("sample-code ready")));
    const replay = await f.api.replay(key);
    assert.ok(replay.data.includes("https://example.invalid/signin"));
    assert.ok(replay.data.includes("sample-code"));
    assert.ok(!replay.data.includes("b2xk"));
    assert.deepEqual(await f.api.replay(key), { seq: replay.seq, data: "" });
    await f.api.resize({ ...key, cols: 85, rows: 30 });
    await f.api.input({ ...key, data: "one" });
    await waitFor(t, () => assert.ok(f.output.includes("sample-live")));
    const after = await f.api.replay(key);
    assert.ok(after.seq > replay.seq);
    assert.equal(after.data, "");
    await f.api.input({ ...key, data: "two" });
    await waitFor(t, () => assert.equal(f.status.at(-1)?.exitCode, 0));
    assert.equal(f.status.at(-1)?.running, false);
    await waitFor(t, async () => assert.deepEqual(await readdir(f.parent), []));
    assert.deepEqual(
      f.seq,
      f.seq.map((_, i) => i + 1),
    );
    assert.equal(f.trust, 0);
    assert.equal(
      f.status.every((s) => s.urls.length === 0),
      true,
    );
    assert.ok(!JSON.stringify(f.status).includes("sample-"));
    await f.api.close(key);
    assert.deepEqual(f.lifecycle, ["start login test", "exit login test", "closed login"]);
  });
}

test("重载页面后先结束原登录进程树，再按新编号打开，不接受迟到的旧输入", async (t) => {
  const f = await fake(t, "tree");
  const old = await f.api.login(request);
  await waitFor(t, () => assert.match(f.output, /tree_\d+_\d+_ready/));
  const pids = f.output
    .match(/tree_(\d+)_(\d+)_ready/)
    ?.slice(1)
    .map(Number);
  assert.ok(pids);
  for (const pid of pids) assert.equal(processState(pid), "running");
  const next = await f.api.login({ ...request, terminalId: "reloaded" });
  assert.equal(next.terminalId, "reloaded");
  assert.equal(next.loginAgentId, request.agentId);
  assert.notEqual(next.projectDir, old.projectDir);
  // Windows reports a process it has just ended as running for a moment longer.
  await waitFor(t, () => {
    for (const pid of pids) assert.notEqual(processState(pid), "running");
  });
  await assert.rejects(readdir(old.projectDir), { code: "ENOENT" });
  await assert.rejects(f.api.replay(key), /terminal_missing/);
  await assert.rejects(f.api.input({ ...key, data: "late" }), /terminal_missing/);
  await f.api.close(key);
  assert.deepEqual(await f.api.login({ ...request, terminalId: "reloaded" }), next);
  assert.equal(f.calls, 2);
  assert.deepEqual(f.lifecycle, ["start login test", "closed login", "start reloaded test"]);
});

test("旧工作目录被替换时停止交接，原目录恢复后可以重试", async (t) => {
  const f = await fake(t, "release-cwd");
  const first = await f.api.login(request);
  await waitFor(t, () => assert.match(f.output, /released-cwd/));
  const original = join(f.parent, "original");
  const retry = { ...request, terminalId: "retry" };
  await rename(first.projectDir, original);
  await mkdir(first.projectDir);
  await writeFile(join(first.projectDir, "foreign"), "keep");
  try {
    await assert.rejects(f.api.login(retry), /tree_termination_failed/);
    assert.deepEqual(await readdir(first.projectDir), ["foreign"]);
    assert.equal(f.calls, 1);
  } finally {
    await rm(first.projectDir, { recursive: true, force: true });
    await rename(original, first.projectDir);
  }
  assert.equal((await f.api.login(retry)).terminalId, "retry");
  assert.deepEqual(f.lifecycle, ["start login test", "closed login", "start retry test"]);
});

test("同一 AI 并发申请的终端按编号交接，重复编号共用启动结果", async (t) => {
  const f = await fake(t, "hang");
  const second = { ...request, terminalId: "second" };
  const [a, b, again, c] = await Promise.all([
    f.api.login(request),
    f.api.login(second),
    f.api.login(second),
    f.api.login({ ...request, terminalId: "third" }),
  ]);
  assert.deepEqual([a.terminalId, b.terminalId, c.terminalId], ["login", "second", "third"]);
  assert.deepEqual(again, b);
  assert.equal(f.calls, 3);
  assert.deepEqual(f.lifecycle, [
    "start login test",
    "closed login",
    "start second test",
    "closed second",
    "start third test",
  ]);
  assert.equal((await readdir(f.parent)).length, 1);
});

test("登录失败也清掉未取出的回放，重试可以使用新的编号", async (t) => {
  const f = await fake(t, "fail");
  await f.api.login(request);
  await waitFor(t, () => assert.equal(f.status.at(-1)?.exitCode, 23));
  assert.equal((await f.api.replay(key)).data, "");
  assert.deepEqual(await f.api.login(request), f.status.at(-1));
  assert.equal(f.calls, 1);
  const retry = await f.api.login({ ...request, terminalId: "retry" });
  assert.equal(retry.terminalId, "retry");
  assert.equal(f.calls, 2);
  await f.api.close({ terminalId: "retry" });
  assert.deepEqual(await readdir(f.parent), []);
});

test("准备命令时关窗不会迟到启动，也不会让页面抢用另一个终端编号", async (t) => {
  const gate = Promise.withResolvers<LoginCommand>();
  const calls: string[] = [];
  const service = createTerminals({
    isTrusted: () => false,
    loginCommand(id) {
      calls.push(id);
      return calls.length === 1 ? gate.promise : undefined;
    },
  });
  t.after(() => service.close());
  const api = service.handlers;
  const first = assert.rejects(api.login(request), /terminal_stopped/);
  const duplicate = assert.rejects(api.login(request), /terminal_stopped/);
  await assert.rejects(api.login({ ...request, agentId: "second" }), /terminal_exists/);
  await assert.rejects(
    api.login({ ...request, terminalId: "other", agentId: "second" }),
    /unsupported/,
  );
  const next = assert.rejects(api.login({ ...request, terminalId: "retry" }), /unsupported/);
  await api.close(key);
  await Promise.all([first, duplicate, next]);
  assert.deepEqual(calls, ["test", "second", "test"]);
  gate.resolve({ file: "invalid", args: [] });
});

test("换号请求尚未执行就被取消，不关闭仍在使用的登录窗口", async (t) => {
  const f = await fake(t, "hang");
  const first = await f.api.login(request);
  const cancelled = { terminalId: "cancelled" };
  const next = assert.rejects(f.api.login({ ...request, ...cancelled }), /terminal_stopped/);
  await f.api.close(cancelled);
  await next;
  assert.deepEqual(await f.api.login(request), first);
  assert.deepEqual(f.lifecycle, ["start login test"]);
  assert.equal(f.calls, 1);
});

test("卡住的登录进程十分钟后自动关闭", async (t) => {
  const f = await fake(t, "hang");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await f.api.login(request);
    t.mock.timers.tick(599_999);
    assert.equal(f.closed.length, 0);
    assert.equal(f.status.at(-1)?.running, true);
    t.mock.timers.tick(1);
  } finally {
    t.mock.timers.reset();
  }
  await waitFor(t, () => assert.deepEqual(f.closed, ["login"]));
  assert.deepEqual(await readdir(f.parent), []);
  assert.deepEqual(f.lifecycle, ["start login test", "closed login"]);
});

for (const action of ["window", "service"]) {
  test(`关闭登录进程和子进程 ${action}`, async (t) => {
    const f = await fake(t, "tree");
    await f.api.login(request);
    await waitFor(t, () => assert.match(f.output, /tree_\d+_\d+_ready/));
    const pids =
      f.output
        .match(/tree_(\d+)_(\d+)_ready/)
        ?.slice(1)
        .map(Number) ?? [];
    assert.equal(pids.length, 2);
    for (const pid of pids) assert.equal(processState(pid), "running");
    if (action === "window") await Promise.all([f.api.close(key), f.api.close(key)]);
    else await f.service.close();
    await waitFor(t, () => {
      for (const pid of pids) assert.notEqual(processState(pid), "running");
    });
    assert.deepEqual(await readdir(f.parent), []);
    assert.deepEqual(f.lifecycle, ["start login test", "closed login"]);
  });
}
