import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { openBridge } from "../src/index.ts";
import { acceptsAnswer, declarations, parseCall } from "../src/tools.ts";

test("帮手回答只接受问题中的普通字段、正确类型和选项，其他格式留给人", () => {
  const schema = {
    type: "object",
    required: ["pick"],
    properties: {
      pick: { type: "string", enum: ["A", "B"] },
      count: { type: "integer", minimum: 1 },
      custom: { type: "string", pattern: "unknown" },
      hidden: { type: "string", format: "password" },
    },
  };
  assert.ok(acceptsAnswer(schema, { pick: "A", count: 1 }));
  assert.ok(!acceptsAnswer(schema, {}));
  assert.ok(!acceptsAnswer(schema, { pick: "C" }));
  assert.ok(!acceptsAnswer(schema, { pick: "A", count: 1.5 }));
  assert.ok(!acceptsAnswer(schema, { pick: "A", approve: true }));
  assert.ok(!acceptsAnswer(schema, { pick: "A", hidden: "x" }));
  assert.ok(!acceptsAnswer(schema, { pick: "A", custom: "x" }));
});

test("发现与调用用相同权限，只读、通知和动手三种入口均拒绝指定调用者", () => {
  assert.deepEqual(
    declarations("read").map((t) => t.name),
    ["app", "status", "agents", "history"],
  );
  assert.deepEqual(
    declarations("notify").map((t) => t.name),
    ["app", "status", "answer", "agents", "history"],
  );
  assert.equal(declarations("write").length, 9);
  const chart = declarations("write").find((tool) => tool.name === "html_render");
  assert.equal(chart?.annotations.readOnlyHint, false);
  assert.equal(chart?.inputSchema.type, "object");
  assert.equal(chart?.inputSchema.oneOf?.length, 2);
  const chartArgs = {
    kind: "bars",
    title: "统计",
    alt: "已售出两份",
    items: [{ label: "甲", value: 2 }],
  };
  const call = { name: "html_render", arguments: chartArgs };
  assert.deepEqual(parseCall(call, "write"), { name: call.name, args: chartArgs });
  assert.equal(parseCall(call, "read"), undefined);
  assert.equal(parseCall(call, "notify"), undefined);
  for (const field of ["taskId", "turnId", "messageId", "entryId", "path"])
    assert.equal(
      parseCall({ ...call, arguments: { ...chartArgs, [field]: "other" } }, "write"),
      undefined,
    );
  const helper = "95e30ad3-1afc-44da-baee-bff4c05141ee";
  for (const offset of [-1, 1.5, "3", Number.MAX_SAFE_INTEGER + 1])
    assert.equal(parseCall({ name: "status", arguments: { helper, offset } }, "read"), undefined);
  assert.ok(parseCall({ name: "status", arguments: { helper, offset: 140000 } }, "read"));
  for (const access of ["read", "notify", "write"] as const) {
    for (const name of [
      "__proto__",
      "constructor",
      "request",
      "approve",
      "switch_agent",
      "delete",
      "publish",
      "consume_secret",
    ])
      assert.equal(parseCall({ name }, access), undefined);
    assert.equal(parseCall({ name: "history", arguments: { taskId: "self" } }, access), undefined);
    assert.equal(
      parseCall({ name: "delegate", arguments: { task: "a", permission: "all" } }, access),
      undefined,
    );
  }
  assert.equal(parseCall({ name: "delegate", arguments: { task: "a" } }, "read"), undefined);
  assert.equal(
    parseCall(
      { name: "request_secret", arguments: { purpose: "a", field: "b", service: "x", value: "x" } },
      "write",
    ),
    undefined,
  );
});
test("本地管道先验证一次性票据，重复请求不执行，关闭连接取消未完成的操作", async (t) => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const called: string[] = [];
  const pending = Promise.withResolvers<AbortSignal>();
  const binding = await openBridge(
    { command: process.execPath, script: "bridge.ts" },
    "write",
    async (call, id, signal) => {
      called.push(id);
      if (call.name === "agents") return { available: true };
      pending.resolve(signal);
      await once(signal, "abort");
      return {};
    },
    controller.signal,
  );
  assert.ok(binding);
  const env = Object.fromEntries(binding.server.env.map((e) => [e.name, e.value]));
  const path = env.OC_PIPE;
  assert.ok(path);
  assert.ok(!binding.server.args.includes(env.OC_TICKET ?? ""));
  const bad = connect(path);
  const rejected = once(bad, "close");
  bad.write("invalid\n");
  await rejected;
  const socket = connect(path);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const send = (id: number, method: string, params: object) =>
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  const next = async () => {
    const line = await lines.next();
    assert.ok(!line.done);
    return JSON.parse(line.value);
  };
  socket.write(`${String(env.OC_TICKET)}\n`);
  send(1, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal((await next()).result.protocolVersion, "2025-06-18");
  send(2, "tools/list", {});
  assert.equal((await next()).result.tools.length, 9);
  send(3, "tools/call", { name: "agents" });
  assert.match((await next()).result.content[0].text, /available/);
  send(3, "tools/call", { name: "agents" });
  assert.ok((await next()).error);
  const replay = connect(path);
  await once(replay, "error");
  send(4, "tools/call", { name: "history" });
  const signal = await pending.promise;
  const closed = once(socket, "close");
  controller.abort();
  await closed;
  await t.waitFor(() => assert.ok(signal.aborted));
  assert.deepEqual(called, ["3", "4"]);
});
