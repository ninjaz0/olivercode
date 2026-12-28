import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify, stripVTControlCharacters } from "node:util";
import { TerminalApi } from "@olivercode/contracts";
import { conptyStartup } from "../src/conpty.ts";
import { createTerminals, loginShell } from "../src/index.ts";
import { OutputFilter, Replay } from "../src/output.ts";
import { addresses, LocalPages } from "../src/urls.ts";

test("每个分块边界都丢弃标题、剪贴板、超链接、设备查询和其他主机控制", () => {
  const unsafe =
    "\x1b]0;假的标题\x07\x1b]52;c;cGF5bG9hZA==\x1b\\\x1b]8;;https://example.org\x07\x1bP$qm\x1b\\\x1b[6n\x1b[8;99;1t\x9d2;假的标题\x9c\x90qabc\x9c\x07\u202e\x1b_foo\x1b\\";
  for (let i = 0; i <= unsafe.length; i++) {
    const f = new OutputFilter();
    assert.equal(f.push(`甲${unsafe.slice(0, i)}`) + f.push(`${unsafe.slice(i)}乙`), "甲乙");
  }
  const display = "\x1b[31m红\x1b[0m\r\n\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
  const f = new OutputFilter();
  assert.equal([...display].map((c) => f.push(c)).join(""), display);
  assert.equal(f.push(`\x1b]52;c;${"x".repeat(1000000)}`), "");
  assert.equal(f.push("\x07结束"), "结束");
});

test("ConPTY 在首条输入前只回答启动查询，分块不影响顺序且查询不进入回放", async () => {
  for (const show of ["", "\x1b[1t"]) {
    for (const position of ["", "\x1b[6n"]) {
      const startup = `${show}${position}\x1b[c\x1b[?1004h\x1b[?9001h`;
      for (let split = 0; split <= startup.length; split++) {
        const sent: string[] = [];
        const gate = conptyStartup((data) => sent.push(data));
        const command = gate.ready.then(() => sent.push("first\r"));
        const filter = new OutputFilter();
        for (const raw of [startup.slice(0, split), startup.slice(split)]) {
          gate.receive(raw);
          assert.equal(filter.push(raw), "");
        }
        await command;
        gate.receive("\x1b[6n\x1b[c");
        assert.deepEqual(sent, [...(position ? ["\x1b[1;1R"] : []), "\x1b[?1;0c", "first\r"]);
      }
    }
  }
});

test("ConPTY 的普通输出、标题内容、迟到的查询或关闭都不能触发输入", async () => {
  for (const initial of ["\x1b[?9001h\x1b[?1004h", "PS > ", "\x1b]0;\x1b[c\x07", "\x1b[1t"]) {
    const sent: string[] = [];
    const gate = conptyStartup((data) => sent.push(data));
    gate.receive(initial);
    if (initial === "\x1b[1t") gate.finish();
    await gate.ready;
    gate.receive("\x1b[6n\x1b[c");
    assert.deepEqual(sent, []);
  }
});

test("回放按行数和 UTF-8 字节数裁剪，长行也不能超限", () => {
  const replay = new Replay();
  for (let i = 0; i < 6000; i++) replay.append(`${i}\n`);
  let s = replay.snapshot();
  assert.equal(s.seq, 6000);
  assert.equal(s.data.trim().split("\n").length, 5000);
  assert.ok(s.data.startsWith("1000\n"));
  replay.append("中".repeat(3 * 1024 * 1024));
  s = replay.snapshot();
  assert.ok(Buffer.byteLength(s.data) <= 8 * 1024 * 1024);
  assert.equal(s.data, "中".repeat(Math.floor((8 * 1024 * 1024) / 3)));
  replay.append("\n".repeat(6000));
  assert.equal(replay.snapshot().data, "\n".repeat(5000));
});

test("仅报告实际可连接的回环网址，跨片段和颜色标记识别", async (t) => {
  assert.deepEqual(
    addresses(
      "http://localhost:9000@host http://localhost.evil:44 http://127.0.0.1:0 http://localhost:88888 https://example.org:45",
    ),
    [],
  );
  assert.deepEqual(addresses("http://0.0.0.0:8000/ http://[::1]:42/x"), [
    "http://127.0.0.1:8000/",
    "http://[::1]:42/x",
  ]);
  const server = createServer((c) => c.destroy());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  let live: string[] = [];
  const pages = new LocalPages((urls) => {
    live = urls;
  });
  t.after(() => {
    pages.close();
    server.close();
  });
  pages.observe("地址 http://loc");
  pages.observe(`alhost:\x1b[32m${port}\x1b[0m/\n`);
  await until(() => live.length > 0);
  assert.deepEqual(live, [`http://localhost:${port}/`]);
  server.close();
  await until(() => !live.length);
});

async function until(condition: () => boolean | Promise<boolean>) {
  // A busy Windows machine can take several seconds just to open PowerShell.
  for (let i = 0; i < 800; i++) {
    if (await condition()) return;
    await delay(25);
  }
  assert.fail("未收到预期的终端事件");
}
const windows = process.platform === "win32";
async function setup(t: TestContext) {
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "oc-term-")));
  const permission = { trusted: true };
  const system = loginShell("win32");
  const env = {
    HOME: projectDir,
    USERPROFILE: projectDir,
    APPDATA: projectDir,
    LOCALAPPDATA: projectDir,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: projectDir,
    TMP: projectDir,
    PS1: "$ ",
  };
  const service = createTerminals({
    isTrusted: (dir) => permission.trusted && dir === projectDir,
    shell: windows
      ? { file: system.file, args: ["-NoLogo", "-NoProfile"], env }
      : { file: "/bin/sh", args: ["-i"], env },
  });
  t.after(async () => {
    await service.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const events: Array<ReturnType<typeof TerminalApi.events.parse>> = [];
  service.subscribe((e) => events.push(TerminalApi.events.parse(e)));
  const at = { terminalId: "t" };
  const args = { ...at, taskId: "task", projectDir, cols: 100, rows: 30 };
  return { api: service.handlers, service, permission, events, at, args, projectDir };
}

test("真实伪终端的信任、输入、调整大小、事件序号、回放、自然退出和关闭", async (t) => {
  const { api, service, permission, events, args, at } = await setup(t);
  assert.match(loginShell("win32").file, /WindowsPowerShell\\v1.0\\powershell.exe$/);
  permission.trusted = false;
  await assert.rejects(api.create(args), { code: "not_trusted" });
  permission.trusted = true;
  await assert.rejects(api.create({ ...args, command: "echo a\necho b" }), {
    code: "invalid_command",
  });
  let promptMs: number | undefined;
  let resultMs: number | undefined;
  let observed = "";
  const stop = service.subscribe((event) => {
    if (event.type !== "output" || !windows) return;
    observed += event.data;
    const text = stripVTControlCharacters(observed);
    const elapsed = Math.round(performance.now() - start);
    if (/PS [^\r\n]*>/.test(text)) promptMs ??= elapsed;
    if (text.includes("OC-result-42")) resultMs ??= elapsed;
  });
  const start = performance.now();
  const info = await api.create({
    ...args,
    title: "测试",
    // Qualify the cmdlet to avoid scanning every installed PowerShell module
    // on a cold runner. The marker is computed, so echoing input cannot pass.
    command: windows
      ? "Microsoft.PowerShell.Utility\\Write-Output ('OC-result-'+(21+21))"
      : "echo OC-result-$((21+21))",
  });
  assert.equal(info.running, true);
  await assert.rejects(api.create(args), { code: "terminal_exists" });
  await api.resize({ ...at, cols: 80, rows: 20 });
  await until(async () =>
    stripVTControlCharacters((await api.replay(at)).data).includes("OC-result-42"),
  );
  stop();
  if (windows) {
    t.diagnostic(`ConPTY: prompt=${promptMs}ms result=${resultMs}ms from create`);
    assert.ok(promptMs !== undefined && resultMs !== undefined);
  }
  assert.equal((await api.list({ projectDir: args.projectDir })).terminals[0]?.title, "测试");
  permission.trusted = false;
  await assert.rejects(api.input({ ...at, data: "x" }), { code: "not_trusted" });
  permission.trusted = true;
  await api.input({
    ...at,
    data: windows
      ? 'Write-Output ("a"+"bc");exit 7\r'
      : "printf '\\033]2;spoof\\007a%s\\n' bc; exit 7\r",
  });
  await until(() => events.some((e) => e.type === "terminal" && !e.terminal.running));
  const replay = await api.replay(at);
  const out = events.filter((e) => e.type === "output");
  assert.equal(out.map((e) => e.data).join(""), replay.data);
  assert.equal(replay.seq, out.length);
  assert.deepEqual(
    out.map((e) => e.seq),
    out.map((_, i) => i + 1),
  );
  assert.ok(replay.data.includes("abc"));
  assert.ok(!replay.data.includes("\x1b]"));
  const terminal = (await api.list({})).terminals[0];
  assert.equal(terminal?.exitCode, 7);
  assert.equal(terminal?.title, "测试");
  await assert.rejects(api.input({ ...at, data: "x" }), { code: "terminal_stopped" });
  await api.close(at);
  assert.equal(events.at(-1)?.type, "closed");
  assert.deepEqual(await api.list({}), { terminals: [] });
});

function gone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw e;
  }
}

test("关闭终端和服务都结束前后台子进程及孙进程", async (t) => {
  const { service, api, projectDir, args } = await setup(t);
  await writeFile(
    join(projectDir, "child.cjs"),
    `
const {spawn}=require("node:child_process");
const fs=require("node:fs");
const child=spawn(process.execPath,["-e","setInterval(()=>{},500)"],{stdio:"ignore"});
fs.writeFileSync(process.argv[2], JSON.stringify([process.pid,child.pid]));
setInterval(()=>{},500);
`,
  );
  const node = windows
    ? `& '${process.execPath.replaceAll("'", "''")}'`
    : `'${process.execPath.replaceAll("'", "'\\''")}'`;
  for (const terminalId of ["one", "two"]) {
    await api.create({
      ...args,
      terminalId,
      command: `${node} child.cjs ${terminalId}${windows || terminalId === "two" ? "" : " &"}`,
    });
    let pids: number[] = [];
    await until(async () => {
      try {
        pids = JSON.parse(await readFile(join(projectDir, terminalId), "utf8"));
        return pids.length === 2;
      } catch {
        return false;
      }
    });
    assert.ok(pids.every((pid) => !gone(pid)));
    if (terminalId === "one")
      await Promise.all([api.close({ terminalId }), api.close({ terminalId })]);
    else await service.close();
    await until(() => pids.every(gone));
    assert.ok(pids.every(gone));
  }
});

test("自然退出、关闭终端和关闭服务后，持有伪终端的 Node 进程能自行退出", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "oc-pty-exit-"));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  // execFile rejects on timeout, signal or non-zero exit. A completed close()
  // alone would miss a worker or pipe that keeps the event loop alive.
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(import.meta.dirname, "exit.ts")],
    {
      cwd,
      timeout: 30000,
      killSignal: "SIGKILL",
      windowsHide: true,
    },
  );
  assert.equal(stdout.trim(), "closed");
});

test("信任检查期间关闭终端或服务，不会延迟创建进程", async (t) => {
  const { args, projectDir } = await setup(t);
  for (const shutdown of [false, true]) {
    const gate = Promise.withResolvers<boolean>();
    const service = createTerminals({
      isTrusted: () => gate.promise,
      shell: {
        file: process.execPath,
        args: ["--version"],
        env: { HOME: projectDir, USERPROFILE: projectDir },
      },
    });
    let created = false;
    service.subscribe((e) => {
      if (e.type === "terminal") created = true;
    });
    const creating = service.handlers.create(args);
    if (shutdown) await service.close();
    else await service.handlers.close({ terminalId: args.terminalId });
    gate.resolve(true);
    await assert.rejects(creating, { code: shutdown ? "closed" : "terminal_stopped" });
    assert.equal(created, false);
    await service.close();
  }
});
