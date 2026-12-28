import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { type TestContext, test } from "node:test";
import {
  AppSettings,
  EngineRequest,
  FlowsApi,
  ManagedPolicy,
  OutsideApi,
  type Response,
} from "@olivercode/contracts";
import { fixture, gitPath } from "../../../packages/engine/test/fixture.ts";
import { assemble } from "../../desktop/src/assembly.ts";
import { devDirectory } from "../../desktop/src/config.ts";
import { commandScript } from "../../desktop/src/terminal-command.ts";
import { claim, serve } from "../../host/src/channel.ts";
import { runCli } from "../src/cli.ts";

async function execute(root: string, ...args: string[]) {
  const out: string[] = [],
    err: string[] = [];
  const code = await runCli(args, {
    root,
    packaged: false,
    input: async () => "管道输入",
    out: (v) => out.push(v),
    err: (v) => err.push(v),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
async function profile(t: TestContext) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const name = randomUUID();
  const root = devDirectory("", name);
  cleanup.defer(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const release = await claim(root);
  assert.ok(release);
  cleanup.defer(release);
  return { name, root, cleanup };
}
test("桌面和命令行联调模拟转接器，管道输入、中文空格路径、审批和纯净结果", async (t) => {
  const { name, root, cleanup } = await profile(t);
  const dir = await realpath(await mkdtemp(join(tmpdir(), "oc-中文 项目-")));
  cleanup.defer(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const config = {
    dataDir: root,
    gitPath,
    builtinDir: resolve(import.meta.dirname, "../../../tools"),
    adapter: {
      id: "test" as const,
      executable: process.execPath,
      script: resolve(import.meta.dirname, "../../../packages/testing-agent/src/child.ts"),
    },
    ai: { mode: "simulation" as const },
  };
  const stop = new AbortController();
  const backend = await assemble(config, () => {}, stop.signal);
  assert.ok(backend);
  cleanup.defer(async () => {
    stop.abort();
    await backend.close();
  });
  await backend.start();
  const host = await serve(root, {
    background: true,
    realAI: false,
    allowed: () => true,
    call: backend.dispatch,
    async snapshot() {
      return { type: "ready", settings: backend.current, tasks: backend.tasks, seq: backend.seq };
    },
  });
  cleanup.defer(host.close);
  const run = ["run", "-", "--project", dir, "--wait", "--json"];
  assert.equal((await execute(root, "pair", "--json")).code, 2);
  assert.equal((await execute(root, ...run)).code, 2);
  const trust = (await backend.dispatch(
    {
      service: "engine",
      method: "request",
      input: { type: "trust", projectDir: dir, commandId: randomUUID() },
    },
    { folder: dir },
  )) as Response;
  assert.ok(trust.type === "receipt" && trust.status === "done");
  const child = spawn(process.execPath, [resolve(import.meta.dirname, "../src/index.ts"), ...run], {
    cwd: dir,
    env: { ...process.env, OLIVERCODE_DEV_PROFILE: name },
  });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (v) => {
    stdout += v;
  });
  child.stderr.setEncoding("utf8").on("data", (v) => {
    stderr += v;
  });
  child.stdin.end("跑一遍测试，把失败的修了");
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(code, 2, stdout + stderr);
  const { taskId, state } = JSON.parse(stdout);
  assert.equal(state, "awaiting_approval");
  assert.match(stderr, /桌面/);
  assert.equal((await execute(root, "send", taskId, "不是回答")).code, 2);
  const conversation = (await backend.dispatch({
    service: "engine",
    method: "request",
    input: { type: "conversation", taskId },
  })) as Response;
  assert.ok(conversation.type === "conversation");
  assert.ok(
    conversation.entries.some((e) => e.kind === "message" && e.text === "跑一遍测试，把失败的修了"),
  );
  const entry = conversation.entries.find((e) => e.kind === "approval");
  assert.ok(entry?.kind === "approval");
  const option = entry.approval.options.find((a) => a.kind === "allow_once");
  assert.ok(option);
  await backend.dispatch({
    service: "engine",
    method: "request",
    input: {
      type: "approve",
      taskId,
      commandId: randomUUID(),
      requestId: entry.approval.requestId,
      optionId: option.optionId,
    },
  });
  const result = await execute(root, "wait", taskId);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "写好了。");
  assert.match(await readFile(join(dir, "模拟结果.txt"), "utf8"), /已完成/);
  const invite = OutsideApi.methods.invite.output.parse(
    await backend.dispatch({ service: "outside", method: "invite", input: { name: "本机编辑器" } }),
  );
  const mcp = spawn(process.execPath, [resolve(import.meta.dirname, "../src/index.ts"), "mcp"], {
    cwd: dir,
    env: {
      ...process.env,
      ...JSON.parse(invite.config).mcpServers.olivercode.env,
      OLIVERCODE_DEV_PROFILE: name,
    },
  });
  const closed = new Promise((resolve) => mcp.once("close", resolve));
  cleanup.defer(async () => {
    if (mcp.exitCode === null) mcp.kill();
    await closed;
  });
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const rpc = async (method: string, params: object) => {
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
    const line = await lines.next();
    assert.ok(!line.done);
    const msg = JSON.parse(line.value);
    assert.equal(msg.id, id);
    return msg;
  };
  assert.equal(
    (await rpc("initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "editor" } }))
      .result.serverInfo.name,
    "olivercode",
  );
  await backend.dispatch({
    service: "outside",
    method: "decide",
    input: { id: invite.id, projectDir: dir, days: 1, permission: "operate" },
  });
  assert.equal((await rpc("tools/list", {})).result.tools.length, 7);
  const read = await rpc("tools/call", { name: "read_task", arguments: { taskId } });
  assert.match(JSON.stringify(read.result.structuredContent), /写好了/);
  const started = await rpc("tools/call", {
    name: "send_message",
    arguments: { taskId, text: "检查进度", requestId: "more" },
  });
  assert.equal(started.result.structuredContent.taskId, taskId);
  const blocked = await rpc("tools/call", { name: "wait_task", arguments: { taskId } });
  assert.equal(blocked.result.structuredContent.needsUser, true);
  await rpc("tools/call", { name: "stop_task", arguments: { taskId, requestId: "stop" } });
  await backend.dispatch({ service: "outside", method: "revoke", input: { id: invite.id } });
  assert.ok((await rpc("tools/list", {})).error);
  mcp.stdin.end();
  assert.equal(await closed, 0);
  const backup = await execute(root, "backup", "create", "--json");
  assert.equal(backup.code, 0, backup.out);
  assert.ok(
    (await execute(root, "backup", "list", "--json")).out.includes(JSON.parse(backup.out).backupId),
  );
  const flow = FlowsApi.methods.save.output.parse(
    await backend.dispatch({
      service: "flows",
      method: "save",
      input: FlowsApi.methods.save.input.parse({
        revision: 0,
        projectDir: dir,
        definition: {
          title: "核对结果",
          version: 1,
          agentId: "test",
          permission: "ask",
          steps: [{ id: "check", title: "核对", kind: "ask", question: "继续吗？" }],
        },
      }),
    }),
  );
  const waiting = await execute(root, "flow", "run", flow.flowId, "--wait", "--json");
  assert.equal(waiting.code, 2, waiting.out);
  const runId = JSON.parse(waiting.out).runId;
  assert.equal(JSON.parse(waiting.out).state, "waiting");
  for (const args of [
    ["list"],
    ["theme", "dark"],
    ["project", "list"],
    ["backup", "list"],
    ["usage", "--date", "2026-12-01"],
    ["cost"],
    ["quota"],
    ["schedule", "list"],
    ["flow", "list"],
    ["flow", "pending"],
    ["flow", "runs", flow.flowId],
    ["flow", "show", runId],
    ["flow", "stop", runId],
    ["remote", "status"],
    ["trace"],
    ["processes"],
    ["settle", taskId],
  ]) {
    const r = await execute(root, ...args, "--json");
    assert.equal(r.code, 0, args.join(" ") + r.out);
    JSON.parse(r.out);
  }
});
test("同一份组织规则同时约束命令行、桌面和引擎，拒绝放宽，仍能查看求助方式", async (t) => {
  const { root, cleanup } = await profile(t);
  const policy = ManagedPolicy.parse({
    schema: 1,
    revision: 7,
    agents: ["codex", "claude"],
    permissionCeiling: "ask",
    disabled: ["network"],
    locked: { theme: "dark" },
    support: "信息中心 · 分机 305",
  });
  const path = join(root, "policy.json");
  await writeFile(path, JSON.stringify(policy));
  assert.deepEqual(
    JSON.parse((await execute(root, "policy", "validate", path, "--json")).out),
    policy,
  );
  const stop = new AbortController();
  const backend = await assemble(
    {
      organization: { path, source: "file", policy },
      dataDir: root,
      gitPath,
      builtinDir: resolve(import.meta.dirname, "../../../tools"),
      ai: { mode: "simulation" },
      adapter: {
        id: "test",
        executable: process.execPath,
        script: resolve(import.meta.dirname, "../../../packages/testing-agent/src/child.ts"),
      },
    },
    () => {},
    stop.signal,
  );
  assert.ok(backend);
  cleanup.defer(async () => {
    stop.abort();
    await backend.close();
  });
  await backend.start();
  const host = await serve(root, {
    background: true,
    realAI: false,
    allowed: () => true,
    call: backend.dispatch,
    async snapshot() {
      return { type: "ready", settings: backend.current, tasks: backend.tasks, seq: backend.seq };
    },
  });
  cleanup.defer(host.close);
  const info = await execute(root, "policy", "show", "--json");
  assert.deepEqual(JSON.parse(info.out).policy, policy);
  assert.equal((await execute(root, "theme")).out, "dark");
  assert.equal((await execute(root, "theme", "light")).code, 1);
  assert.deepEqual(JSON.parse((await execute(root, "quota", "--json")).out), []);
  await assert.rejects(
    backend.dispatch({ service: "remote", method: "plan", input: { mode: "lan", port: 7065 } }),
    /managed_policy/,
  );
  await assert.rejects(
    backend.dispatch({ service: "settings", method: "set", input: { theme: "light" } }),
    /managed_policy/,
  );
  const ceiling = await backend.dispatch({ service: "setup", method: "policy", input: {} });
  assert.deepEqual(ceiling, { permissionCeiling: "ask" });
});
test("send 不替 answer 回答，明确题号后继续，失败退出 1", async (t) => {
  const { root, cleanup } = await profile(t);
  const f = await fixture(t, {
    turns: [[{ op: "question" }, { op: "text", text: "回答成功" }], [{ op: "crash" }]],
  });
  await f.trust();
  const host = await serve(root, {
    background: false,
    realAI: false,
    allowed: () => true,
    async snapshot() {
      throw Error();
    },
    call: async (c) =>
      c.service === "settings" ? AppSettings.parse({}) : f.send(EngineRequest.parse(c.input)),
  });
  cleanup.defer(host.close);
  await f.create();
  await f.wait("awaiting_answer");
  const r = await execute(root, "send", "t", "新消息", "--json");
  assert.equal(r.code, 2, r.err);
  const reply = await execute(
    root,
    "answer",
    "t",
    JSON.parse(r.out).question.requestId,
    '{"name":"完成"}',
    "--wait",
    "--json",
  );
  assert.equal(reply.code, 0, reply.out);
  assert.equal(JSON.parse(reply.out).text, "回答成功");
  const failed = await execute(root, "send", "t", "继续", "--wait", "--json");
  assert.equal(failed.code, 1);
  assert.equal(JSON.parse(failed.out).state, "failed");
});
test("不启动引擎也可诊断，只显示脱敏记录", async (t) => {
  const { root } = await profile(t);
  await mkdir(join(root, "logs"));
  await writeFile(
    join(root, "logs", "2026-01-01.log"),
    "2026-01-01T00:00:00.000Z start\n/private/note\n",
  );
  const offline = await execute(root, "list", "--json");
  assert.equal(offline.code, 1);
  assert.match(offline.err, /打开 OliverCode/);
  const d = await execute(root, "doctor", "--json");
  assert.equal(d.code, 0);
  assert.doesNotMatch(d.out, /private/);
  assert.match(d.out, /start/);
  assert.equal((await execute(root, "version")).out, "0.1.0");
});
test("登录脚本向自带命令行转交原始参数", async (t) => {
  const { root } = await profile(t);
  const file = join(root, "a ' b.mjs");
  await writeFile(file, "console.log(JSON.stringify(process.argv.slice(2)))");
  const script = commandScript(process.execPath, process.platform === "win32", file);
  const path = join(root, process.platform === "win32" ? "oc.cmd" : "oc");
  await writeFile(path, script, { mode: 0o700 });
  const proc =
    process.platform === "win32"
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", path, "run", "消息", "--json"])
      : spawn(path, ["run", "消息", "--json"]);
  let text = "";
  proc.stdout.on("data", (v) => {
    text += v;
  });
  await new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", resolve);
  });
  assert.deepEqual(JSON.parse(text), ["--olivercode-installed", "run", "消息", "--json"]);
});
