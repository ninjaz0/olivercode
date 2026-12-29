import assert from "node:assert/strict";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type OutsideAction, OutsideApi } from "@olivercode/contracts";
import { fixture, temporary } from "../../../packages/engine/test/fixture.ts";
import { mcpSession } from "../../cli/src/mcp.ts";
import { invoke, parseCall } from "../../desktop/src/wire.ts";
import { outsideService } from "../src/outside.ts";
import { authorizeCli } from "../src/scope.ts";

async function setup(t: TestContext) {
  const base = temporary(t);
  let server: ReturnType<typeof outsideService>;
  const f = await fixture(
    t,
    {
      turns: [
        [{ op: "text", text: "别的项目" }],
        [{ op: "text", text: "收到" }],
        [{ op: "text", text: "已完成" }],
        [{ op: "wait", ms: 1200 }],
        [{ op: "text", text: "下一轮" }],
      ],
    },
    2,
    base,
    {
      outsideCommand: (...args) => server.guard(...args),
    },
  );
  await f.trust();
  const dir = await realpath(f.projectDir);
  const projects = [dir];
  let enabled = true;
  function open() {
    server = outsideService({
      file: join(f.root, "apps.sqlite"),
      launch: { command: "OliverCode", args: ["cli.mjs"], env: {} },
      projects: () => projects,
      trusted: async (d) => projects.includes(d),
      enabled: () => enabled,
      readReceipt: (id) => f.engine.readReceipt(id),
      request: f.send,
      agent: () => "test",
    });
    return server;
  }
  const initial = open();
  base.cleanup.defer(() => server.close());
  const invite = await initial.handlers.invite({ name: "编辑器" });
  const key = JSON.parse(invite.config).mcpServers.olivercode.env.OLIVERCODE_MCP_KEY;
  const identity = { key, client: "editor" };
  const approve = (permission: "operate" | "read") =>
    server.handlers.decide({ id: invite.id, projectDir: dir, days: 1, permission });
  return {
    f,
    dir,
    projects,
    identity,
    invite,
    approve,
    disable() {
      enabled = false;
    },
    async reopen() {
      await server.close();
      await f.reopen();
      open();
    },
    get api() {
      return server.handlers;
    },
    run: (action: OutsideAction) => server.handlers.perform({ ...identity, action }),
  };
}

test("标准流握手和只读清单，服务端拒绝冒名、越权、代答和过期连接", async (t) => {
  const s = await setup(t);
  const replies: object[] = [];
  const session = mcpSession(
    {
      async call(raw) {
        const call = parseCall(raw);
        await authorizeCli(call, {}, async () => "ask");
        return invoke(s.api, call);
      },
      close() {},
    },
    s.identity.key,
    (m) => replies.push(m),
  );
  const rpc = (method: string, params?: object) =>
    session.receive(JSON.stringify({ id: replies.length, jsonrpc: "2.0", method, params }));
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: s.identity.client },
  });
  assert.equal((await s.api.status({})).grants[0]?.client, "editor");
  await assert.rejects(s.run({ name: "list_tasks" }));
  await s.approve("read");
  await rpc("tools/list");
  assert.match(JSON.stringify(replies), /read_task/);
  assert.doesNotMatch(JSON.stringify(replies), /start_task|approve|request_secret/);
  await assert.rejects(s.api.access({ ...s.identity, client: "other" }));
  for (const name of ["approve", "answer", "request_secret", "settings", "login", "app"]) {
    await rpc("tools/call", { name, arguments: {} });
    assert.match(JSON.stringify(replies.at(-1)), /error/);
  }
  await assert.rejects(s.run({ name: "start_task", text: "执行", requestId: "r" }));
  await assert.rejects(
    authorizeCli({ service: "outside", method: "decide", input: {} }, {}, async () => "ask"),
  );
  assert.throws(() =>
    OutsideApi.methods.decide.input.parse({
      id: s.invite.id,
      permission: "operate",
      days: 31,
      projectDir: s.dir,
    }),
  );
  assert.doesNotMatch(JSON.stringify(await s.api.status({})), new RegExp(s.identity.key));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(86400001);
  await assert.rejects(s.run({ name: "list_tasks" }), /outside_denied/);
  t.mock.timers.reset();
  s.disable();
  await assert.rejects(s.run({ name: "list_tasks" }), /managed_policy/);
  session.close();
});
test("外部任务只归授权项目，重启找回原轮次，发消息收紧权限，撤销即失效", async (t) => {
  const s = await setup(t);
  await s.api.access(s.identity);
  await s.approve("operate");
  const other = join(s.f.root, "另一个项目");
  await mkdir(other);
  await s.f.trust(other);
  await s.f.create("other", other);
  await s.f.wait("completed", "other");
  await assert.rejects(s.run({ name: "read_task", taskId: "other" }));
  const start = { name: "start_task", requestId: "one", text: "昨天的任务" } as const;
  const { taskId } = await s.run(start);
  assert.ok(typeof taskId === "string");
  const first = await s.f.wait("completed", taskId);
  assert.equal(first.task.createdByApp, "编辑器");
  assert.equal((await s.run(start)).taskId, taskId);
  const visible = (await s.run({ name: "list_tasks" })).tasks;
  assert.ok(Array.isArray(visible) && visible.length === 1);
  assert.doesNotMatch(JSON.stringify(visible), /别的项目|other/);
  await assert.rejects(s.run({ ...start, text: "重复编号" }));
  await s.f.send({ type: "set_permission", commandId: "allow", taskId, permission: "all" });
  await s.run({ name: "send_message", taskId, text: "请接着做", requestId: "two" });
  assert.equal((await s.f.wait("completed", taskId)).task.permission, "ask");
  assert.equal((await s.run({ name: "wait_task", taskId })).success, true);
  assert.deepEqual(
    (await s.run({ name: "read_task", taskId, after: Date.now() + 1 })).messages,
    [],
  );
  await s.reopen();
  const receipt = await s.run({ name: "get_result", requestId: "one" });
  assert.equal(receipt.turnId, first.task.turnId);
  assert.equal(receipt.output, "收到");
  assert.equal((await s.f.conversation(taskId)).turns.length, 2);
  await s.run({ name: "send_message", taskId, text: "等待", requestId: "three" });
  const running = await s.f.wait("running", taskId);
  const stop = { name: "stop_task", taskId, requestId: "stop-one" } as const;
  await s.run(stop);
  await s.f.wait("stopped", taskId);
  await s.run({ name: "send_message", taskId, text: "新的检查", requestId: "four" });
  await s.f.wait("completed", taskId);
  const repeated = await s.run(stop);
  assert.equal(repeated.turnId, running.task.turnId);
  assert.equal(repeated.state, "stopped");
  assert.equal((await s.f.conversation(taskId)).task.state, "completed");
  await s.api.revoke({ id: s.invite.id });
  await assert.rejects(s.run({ name: "wait_task", taskId }));
});

test("允许所有信任的项目时能跨项目看和派，新任务要说清在哪个项目，过期后能续期", async (t) => {
  const s = await setup(t);
  await s.api.access(s.identity);
  const other = join(await realpath(s.f.root), "另一个项目");
  await mkdir(other);
  await s.f.trust(other);
  s.projects.push(other);
  await s.f.create("other", other);
  await s.f.wait("completed", "other");
  await s.api.decide({ id: s.invite.id, permission: "operate", days: 1 });
  const { tasks } = await s.run({ name: "list_tasks" });
  assert.ok(Array.isArray(tasks));
  assert.deepEqual(
    tasks.map((x) => (x as { projectDir: string }).projectDir),
    [other],
  );
  const start = { name: "start_task", requestId: "one", text: "接着做" } as const;
  await assert.rejects(s.run(start), /outside_project/);
  await assert.rejects(s.run({ ...start, projectDir: s.f.root }), /outside_project/);
  const { taskId } = await s.run({ ...start, projectDir: other });
  assert.ok(typeof taskId === "string");
  assert.equal((await s.f.wait("completed", taskId)).task.projectDir, other);
  s.projects.pop();
  await assert.rejects(s.run({ name: "read_task", taskId: "other" }), /outside_unknown/);
  await s.approve("read");
  assert.equal((await s.api.status({})).grants[0]?.all, undefined);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 86400000 });
  await assert.rejects(s.run({ name: "list_tasks" }), /outside_denied/);
  await s.approve("read");
  assert.ok(Array.isArray((await s.run({ name: "list_tasks" })).tasks));
  t.mock.timers.reset();
});
