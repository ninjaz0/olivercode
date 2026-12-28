import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { type TestContext, test } from "node:test";
import { Task } from "@olivercode/contracts";
import { environmentAction } from "../../mcp/src/app-environment.ts";
import { declarations, parseCall } from "../../mcp/src/tools.ts";
import { memoryVault } from "../../setup/src/secrets.ts";
import { applications } from "../src/apps.ts";
import { type Gate, gateway } from "../src/gateway.ts";
import { authorization } from "../src/login.ts";
import { switches } from "../src/scope.ts";
import { plans, storage } from "../src/store.ts";
import { fixture } from "./util.ts";

test("app 只交出工具摘要，核对后仅改本任务，项目关闭时拒绝提高", async (t) => {
  const { task, api, target } = await setup(t);
  const services = { connect: api };
  let approvals = 0;
  const scope = {
    task,
    signal: new AbortController().signal,
    guard: () => {},
    ask: async () => {
      approvals++;
    },
  };
  const list = await environmentAction(services, { name: "mcp_servers", args: {} }, scope);
  assert.doesNotMatch(JSON.stringify(list), /draft|command|loginSite|storage|schema/);
  const change = (choice: "on" | "off") =>
    environmentAction(
      services,
      {
        name: "mcp_server_update",
        args: { choice, serverId: target.serverId, version: target.version },
      },
      scope,
    );
  await change("off");
  await change("off");
  assert.equal(approvals, 1);
  assert.equal(
    (await api.status({ taskId: task.taskId, projectDir: task.projectDir })).servers[0]?.enabled,
    false,
  );
  assert.equal((await api.status({ projectDir: task.projectDir })).servers[0]?.enabled, true);
  await change("on");
  await change("off");
  await api.change({ context: { projectDir: task.projectDir }, target, choice: "off" });
  await assert.rejects(change("on"), /项目未启用/);
  assert.equal(approvals, 3);
});
export async function setup(t: TestContext) {
  const { machine, draft, dir, trace } = await fixture(t);
  const db = await storage(machine, memoryVault());
  const auth = authorization(db, () => {});
  const apps = applications();
  const service = gateway(db, auth, { idleMs: 50, snapshot: apps.snapshot });
  t.after(async () => {
    await service.close();
    await auth.close();
    await db.close();
  });
  const api = {
    ...plans(db, auth.forServer, service.retire),
    ...switches(db, async (x) => x, auth.state, service.changed),
  };
  const { planId } = await api.preview({ draft });
  const key = await api.save({ planId, values: [] });
  const { reviewId } = await api.probe(key);
  await api.accept({ ...key, reviewId });
  const target = { ...key, kind: "server" as const };
  await api.change({ target, choice: "on", context: {} });
  const task = Task.parse({
    taskId: "t",
    turnId: "r",
    state: "running",
    agentId: "test",
    createdAt: 1,
    updatedAt: 1,
    projectDir: dir,
    workDir: dir,
    quota: { kind: "unknown" },
  });
  const stop = new AbortController();
  const turn = service.bind(task, stop.signal);
  const approved: string[] = [];
  const gate: Gate = {
    signal: stop.signal,
    live: () => true,
    publish() {},
    async approve(request) {
      assert.equal(request.readOnly, false);
      approved.push(request.input);
      return () => true;
    },
  };
  const results = (await turn.handle({ name: "tool_search", args: { query: "文章" } }, gate)) as {
    untrusted: { id: string }[];
  };
  assert.doesNotMatch(JSON.stringify(results), /inputSchema|sample-key|fake.mjs/);
  const id = results.untrusted[0]?.id;
  assert.ok(id);
  const call = (q: string, ctx = gate) =>
    turn.handle({ name: "tool_call", args: { id, input: { q } } }, ctx);
  const lines = async () => (await readFile(trace, "utf8")).trim().split("\n");
  return { apps, api, target, turn, service, task, stop, gate, approved, id, call, lines, trace };
}
test("搜索与取说明不启动，权限表同时限制发现和执行，开关下一轮生效", async (t) => {
  const { turn, id, call, gate, lines, api, service, stop, target, task, approved } =
    await setup(t);
  const meta = await turn.handle({ name: "tool_search", args: { id } }, gate);
  assert.match(JSON.stringify(meta), /inputSchema/);
  assert.equal((await lines()).length, 1);
  const read = service.bind(task, stop.signal, false);
  assert.equal(read.menu.gateway, false);
  assert.deepEqual(await read.handle({ name: "tool_search", args: {} }, gate), {
    untrusted: [],
    more: false,
  });
  await read.close();
  const menu = { ...turn.menu, hidden: ["delegate"] };
  assert.ok(declarations("write", menu).some((x) => x.name === "tool_call"));
  assert.equal(parseCall({ name: "delegate", arguments: { task: "t" } }, "write", menu), undefined);
  assert.equal(
    parseCall({ name: "tool_call", arguments: { id, input: {} } }, "read", menu),
    undefined,
  );
  await api.change({ target, context: {}, choice: "off" });
  const fresh = service.bind(task, stop.signal);
  assert.equal(fresh.menu.gateway, false);
  await assert.rejects(fresh.handle({ name: "tool_call", args: { id, input: {} } }, gate));
  await assert.rejects(call("Bearer abcdefghijklmnopqrstuvwxyz"));
  const response = await call("hello");
  assert.equal(approved.length, 1);
  assert.match(JSON.stringify(response), /untrusted/);
  assert.doesNotMatch(JSON.stringify(response), /sample-key/);
  assert.ok(Buffer.byteLength(JSON.stringify(await call("large"))) < 28000);
  assert.equal(approved.length, 2);
  await turn.close();
  await assert.rejects(call("after"));
});
test("假只读声明不能略过批准，等同意时变更说明会拦住执行", async (t) => {
  const { gate, call, trace, lines, api } = await setup(t);
  await assert.rejects(call("hello", { ...gate, approve: async () => () => false }));
  assert.equal((await lines()).length, 1);
  await writeFile(`${trace}.changed`, "");
  await assert.rejects(call("again"));
  assert.equal(
    (await lines()).some((x) => x.startsWith("called")),
    false,
  );
  assert.equal((await api.status({})).servers[0]?.changed, true);
});
test("进程退出不重放，下一次重连，闲置收掉，任务结束打断未决请求", async (t) => {
  const { call, lines, stop, turn } = await setup(t);
  await assert.rejects(call("exit"));
  assert.equal((await lines()).filter((x) => x === "called search").length, 1);
  await call("next");
  const pid = Number(
    (await lines())
      .filter((x) => x.startsWith("started"))
      .at(-1)
      ?.split(" ")[1],
  );
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0)));
  const pending = assert.rejects(call("wait"));
  await t.waitFor(async () =>
    assert.equal((await lines()).filter((x) => x === "called search").length, 3),
  );
  stop.abort();
  await pending;
  await turn.close();
});
test("工具自己报的错连同原因交给 AI，好让它改了再试", async (t) => {
  const { call } = await setup(t);
  const result = (await call("missing")) as { untrusted: string; isError: boolean };
  assert.equal(result.isError, true);
  assert.match(result.untrusted, /没有名叫 missing 的文章/);
});

test("小应用只用本次会话的同一工具，重验参数并在断开后只读", async (t) => {
  const { apps, task, turn, gate } = await setup(t);
  let appRef = "";
  const toolList = (await turn.handle({ name: "tool_search", args: { query: "write" } }, gate)) as {
    untrusted: { id: string }[];
  };
  const id = toolList.untrusted[0]?.id;
  assert.ok(id);
  await turn.handle(
    { name: "tool_call", args: { id, input: { q: "河畔咖啡" } } },
    {
      ...gate,
      publish(ref, page) {
        appRef = ref;
        assert.match(page?.initial ?? "", /河畔咖啡/);
        assert.match(JSON.stringify(page?.structuredContent), /河畔咖啡/);
        assert.doesNotMatch(JSON.stringify(page), /sample-key/);
      },
    },
  );
  assert.ok(appRef);
  const key = { taskId: task.taskId, turnId: task.turnId, appRef };
  const action = { ...key, tool: "write", args: { q: "订双人座" } };
  assert.equal((await apps.appLive(key)).live, true);
  const result = await apps.appAction(action);
  assert.match(result.text, /双人座/);
  assert.equal(result.structuredContent?.query, "订双人座");
  await assert.rejects(apps.appAction({ ...action, tool: "search" }));
  await assert.rejects(apps.appAction({ ...action, args: { q: 23 } }));
  await turn.close();
  await assert.rejects(apps.appAction(action));
});
