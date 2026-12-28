import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AppSettings, ServiceError } from "@olivercode/contracts";
import { Grants } from "../../engine/src/grants.ts";
import { fixture as engineFixture } from "../../engine/test/fixture.ts";
import { createBackup } from "../../health/src/maintenance.ts";
import { openBridge } from "../../mcp/src/index.ts";
import { memoryVault } from "../../setup/src/secrets.ts";
import { applications } from "../src/apps.ts";
import { digest } from "../src/config.ts";
import { gateway } from "../src/gateway.ts";
import { authorization } from "../src/login.ts";
import { reviewedRead } from "../src/read.ts";
import { switches } from "../src/scope.ts";
import { lookup, plans, storage } from "../src/store.ts";
import { fixture } from "./util.ts";

test("真实本机桥要求按参数同意，记住和收回走引擎；写入不能选一直允许", async (t) => {
  const { machine, draft, trace } = await fixture(t);
  const db = await storage(machine, memoryVault());
  const auth = authorization(db, () => {});
  const apps = applications();
  const service = gateway(db, auth, {
    snapshot: apps.snapshot,
    readOnly: (_, name) => name === "search",
  });
  const api = {
    ...plans(db, auth.forServer, service.retire),
    ...switches(db, async (x) => x, auth.state, service.changed),
  };
  const { planId } = await api.preview({ draft });
  const key = await api.save({ planId, values: [] });
  const { reviewId } = await api.probe(key);
  await api.accept({ ...key, reviewId });
  await api.change({ target: { kind: "server", ...key }, context: {}, choice: "on" });
  const s = lookup(db.present(), key);
  assert.equal(reviewedRead(s, "get_file_contents", { owner: "a", repo: "b", path: "c" }), false);
  const call = (name: string, q: string) => ({
    op: "mcp" as const,
    name: "tool_call",
    args: { id: digest([key.serverId, s.revision, name]).slice(0, 32), input: { q } },
  });
  const search = call("search", "a");
  const settings = AppSettings.parse({});
  const write = call("write", "改一次");
  const full = "x".repeat(24 * 1024 - 8);
  const f = await engineFixture(
    t,
    {
      mcp: true,
      turns: [
        [search, search, call("search", "b"), search, call("write", "a")],
        [write, call("write", full), search],
        [write],
        [write],
        [write],
        [write],
        [write],
      ],
    },
    1,
    undefined,
    {
      gateway: service,
      appSettings: () => settings,
      mcp: {
        command: process.execPath,
        script: join(import.meta.dirname, "../../mcp/src/bridge.ts"),
      },
    },
  );
  t.after(async () => {
    await service.close();
    await auth.close();
    await db.close();
  });
  await f.trust();
  await f.create();
  async function prompt(name: string, q: string, choice: string) {
    const entry = (await f.wait("awaiting_approval")).entries.find(
      (e) => e.kind === "approval" && e.approval.status === "pending",
    );
    assert.ok(entry?.kind === "approval" && entry.approval.scope?.tool === "external");
    assert.equal(entry.approval.scope.operation, name);
    assert.equal(
      entry.approval.options.find((x) => x.optionId === "task")?.name,
      "这个任务里都允许这个工具",
    );
    assert.equal(entry.approval.rawInput, JSON.stringify({ q }));
    assert.equal(
      entry.approval.options.some((o) => o.optionId === "always"),
      name === "search",
    );
    if (q === "b") {
      const [grant] = await f.engine.delegates.handlers.grants({});
      assert.ok(grant?.tool === "external");
      await f.engine.delegates.handlers.revoke({ grantId: grant.grantId });
    }
    await f.send({
      type: "approve",
      commandId: randomUUID(),
      taskId: "t",
      requestId: entry.approval.requestId,
      optionId: choice,
    });
  }
  await prompt("search", "a", "always");
  await prompt("search", "b", "once");
  await prompt("search", "a", "once");
  await prompt("write", "a", "deny");
  const conversation = await f.wait("completed");
  assert.doesNotMatch(JSON.stringify(conversation), /sample-key|private diagnostics|fake.mjs/);
  assert.equal((await readFile(trace, "utf8")).match(/called search/g)?.length, 4);
  assert.equal((await f.engine.delegates.handlers.grants({})).length, 0);
  const next = () => f.send({ type: "send", commandId: randomUUID(), taskId: "t", text: "继续" });
  const change = (permission: "ask" | "all") =>
    f.send({ type: "set_permission", commandId: randomUUID(), taskId: "t", permission });
  await next();
  await prompt("write", "改一次", "task");
  await prompt("search", "a", "once");
  const second = await f.wait("completed");
  const app = second.entries.find((e) => e.kind === "message" && e.appRef);
  assert.ok(app?.kind === "message" && app.appRef);
  assert.doesNotMatch(JSON.stringify(second), /<table>/);
  assert.match(f.engine.readApp(app.appRef)?.html ?? "", /<table>/);
  const data = join(f.root, "data");
  const { backupId } = await createBackup(join(data, "engine.sqlite"));
  const backup = new DatabaseSync(join(data, "repair-backups", `${backupId}.sqlite`), {
    readOnly: true,
  });
  try {
    const row = backup
      .prepare("SELECT body FROM records WHERE bucket='appPages' AND id=?")
      .get(app.appRef);
    assert.match(String(row?.body), /<table>/);
    assert.doesNotMatch(String(row?.body), /sample-key/);
  } finally {
    backup.close();
  }
  const searchApp = await f.send({ type: "search", text: "改一次" });
  assert.ok(searchApp.type === "search" && searchApp.hits.some((h) => h.entryId === app.entryId));
  assert.ok(
    second.entries.some(
      (e) =>
        e.kind === "approval" &&
        e.approval.automatic &&
        e.approval.rawInput === JSON.stringify({ q: full }),
    ),
  );
  await next();
  await f.wait("completed");
  assert.equal((await f.engine.delegates.handlers.grants({})).length, 0);
  await f.reopen();
  assert.match(f.engine.readApp(app.appRef)?.html ?? "", /<table>/);
  await next();
  await prompt("write", "改一次", "task");
  await f.wait("completed");
  await change("all");
  await change("ask");
  await next();
  await prompt("write", "改一次", "deny");
  await f.wait("completed");
  await change("all");
  await next();
  const automatic = await f.wait("completed");
  assert.ok(
    automatic.entries.some(
      (e) =>
        e.kind === "approval" &&
        e.approval.automatic &&
        e.approval.options.some((o) => o.name === "全部不问"),
    ),
  );
  settings.projectSettings = { [automatic.task.projectDir]: { permission: "ask" } };
  await next();
  await prompt("write", "改一次", "deny");
  await f.wait("completed");
  assert.equal((await readFile(trace, "utf8")).match(/called write/g)?.length, 5);
});

test("经本机桥只返回固定分类文字，不带用户诊断或服务返回的细节", async (t) => {
  const stop = new AbortController();
  t.after(() => stop.abort());
  const bridge = await openBridge(
    { command: process.execPath, script: "bridge.ts" },
    "write",
    async (call) => {
      assert.ok(call.name === "tool_call");
      throw new ServiceError(call.args.id, "private diagnostics");
    },
    stop.signal,
    { gateway: true },
  );
  assert.ok(bridge);
  const env = Object.fromEntries(bridge.server.env.map((e) => [e.name, e.value]));
  assert.ok(env.OC_PIPE && env.OC_TICKET);
  const socket = connect(env.OC_PIPE);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  socket.write(`${env.OC_TICKET}\n`);
  let id = 0;
  async function invoke(method: string, params: object) {
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
    const next = await lines.next();
    assert.ok(!next.done);
    const { result } = JSON.parse(next.value);
    return result;
  }
  await invoke("initialize", { protocolVersion: "2025-06-18" });
  const messages = new Set<string>();
  for (const [code, re] of Object.entries({
    denied: /没有同意/,
    login_required: /登录/,
    connect_failed: /超时/,
    connect_review: /确认清单/,
    connect_input: /参数不合要求/,
  })) {
    const result = await invoke("tools/call", {
      name: "tool_call",
      arguments: { id: code, input: {} },
    });
    assert.equal(result.isError, true);
    const text = result.content[0].text;
    assert.match(text, re);
    assert.doesNotMatch(text, /private diagnostics/);
    messages.add(text);
  }
  assert.equal(messages.size, 5);
  const malformed = await invoke("tools/call", { name: "tool_call", arguments: { input: null } });
  assert.match(malformed.content[0].text, /参数不合要求/);
  socket.destroy();
});

test("任务同意按任务、服务、工具和清单分开，帮手不可复用，收回后旧判断立即失效", async (t) => {
  const f = await engineFixture(t, { turns: [[]] });
  await f.trust();
  await f.create();
  const { task } = await f.wait("completed");
  const g = f.engine.delegates;
  assert.ok(g instanceof Grants);
  const scope = {
    tool: "external" as const,
    projectDir: f.projectDir,
    agentId: "test",
    operation: "search",
    serverId: "s",
    serverName: "示例",
    revision: "a",
    readOnly: true,
  };
  const get = () => g.external(task, scope, "catalog", "ask");
  const permit = get();
  permit.remember();
  assert.equal(get().granted, true);
  assert.equal(g.external(task, { ...scope, revision: "b" }, "catalog", "ask").granted, true);
  assert.equal(g.external(task, scope, "other", "ask").granted, false);
  assert.equal(g.external(task, { ...scope, operation: "write" }, "catalog", "ask").granted, false);
  assert.equal(g.external(task, { ...scope, serverId: "y" }, "catalog", "ask").granted, false);
  assert.equal(g.external({ ...task, taskId: "other" }, scope, "catalog", "ask").granted, false);
  const helper = {
    ...task,
    delegate: {
      parentTaskId: "p",
      parentTurnId: "p1",
      rootTaskId: "p",
      requestId: "r",
      depth: 1,
      copy: false,
    },
  };
  assert.equal(g.external(helper, scope, "catalog", "ask").granted, false);
  g.forgetServer("s");
  assert.equal(permit.current(), false);
  g.external(helper, scope, "catalog", "ask").remember();
  assert.equal(get().granted, false);
  get().remember();
  g.observe({ ...task, agentId: "another" });
  assert.equal(get().granted, false);
  get().remember();
  await f.send({ type: "set_box", box: "archived", taskId: "t", commandId: "archive" });
  await f.send({ type: "set_box", box: "active", taskId: "t", commandId: "restore" });
  assert.equal(get().granted, false);
  get().remember();
  g.forgetTask(task.taskId);
  assert.equal(get().granted, false);
});
