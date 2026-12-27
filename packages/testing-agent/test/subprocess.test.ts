import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { AgentEvent } from "@olivercode/agents";
import { type Script, testingAgent, trace } from "../src/index.ts";
import { waitFor } from "./wait.ts";

function fixture(t: TestContext, script: Script) {
  const root = mkdtempSync(join(tmpdir(), "acp-"));
  const cwd = join(root, "项目 空格");
  mkdirSync(cwd);
  const data = join(root, "data");
  const factory = testingAgent(data, script);
  const events: AgentEvent[] = [];
  const agent = factory(cwd, (event) => events.push(event));
  t.after(async () => {
    await agent.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { agent, data, cwd, events };
}
test("v1 handshake, model selection, chunks, steering, permissions, elicitation, files, quota and fork", async (t) => {
  const { agent, cwd, events, data } = fixture(t, {
    turns: [
      [
        { op: "text", text: "你" },
        { op: "text", text: "好" },
        { op: "thought", text: "想" },
        { op: "tool" },
        { op: "permission" },
        { op: "question" },
        { op: "write", name: "正文 a", text: "ok" },
        { op: "quota" },
        { op: "cursor" },
      ],
    ],
  });
  const status = await agent.status();
  assert.equal(status.models[0]?.id, "default");
  assert.equal(status.login, "authenticated");
  await agent.logout();
  assert.equal((await agent.status()).login, "unauthenticated");
  await agent.login("browser");
  assert.equal((await agent.status()).login, "authenticated");
  const id = await agent.newSession();
  await agent.setModel("default");
  const run = agent.prompt("开始");
  await waitFor(t, () => assert.ok(events.some((e) => e.type === "approval")));
  const event = events.find((e) => e.type === "approval");
  assert.deepEqual(event?.approval.options[0], {
    optionId: "allow:1",
    name: "仅这一次",
    kind: "allow_once",
  });
  assert.throws(() => agent.approve(event?.approval.requestId ?? "", "bogus"));
  await agent.steer("补一句");
  agent.approve(event?.approval.requestId ?? "", "allow:1");
  await waitFor(t, () => assert.ok(events.some((e) => e.type === "question")));
  const question = events.find((e) => e.type === "question");
  agent.answer(question?.question.requestId ?? "", { name: "正文" });
  assert.equal(await run, "end_turn");
  assert.equal(readFileSync(join(cwd, "正文 a"), "utf8"), "ok");
  assert.deepEqual(
    events.filter((e) => e.type === "message").map((e) => e.text),
    ["你", "好", "想"],
  );
  assert.ok(events.some((e) => e.type === "file"));
  assert.ok(events.some((e) => e.type === "quota" && e.quota.kind === "known"));
  assert.ok(trace(data).includes("steer 补一句"));
  const cursor = events.find((e) => e.type === "cursor")?.cursor;
  assert.ok(cursor);
  assert.notEqual(await agent.fork(id, cursor), id);
  await assert.rejects(agent.fork(id, { ...cursor, canFork: false }), /unsupported/);
});
test("undeclared draft methods are never sent, even if the child implements them", async (t) => {
  const { agent, events, data } = fixture(t, {
    turns: [[{ op: "quota" }, { op: "limit" }]],
    basic: true,
  });
  await agent.status();
  const id = await agent.newSession();
  assert.deepEqual(await agent.quota(), { kind: "unknown" });
  await assert.rejects(agent.resume(id), /unsupported/);
  await assert.rejects(agent.steer("no"), /unsupported/);
  await assert.rejects(agent.logout(), /unsupported/);
  await assert.rejects(agent.prompt("no"), /agent_failed/);
  assert.equal(
    events.some((e) => e.type === "quota"),
    false,
  );
  assert.ok(!trace(data).includes("quota"));
});
test("empty quota remains unknown", async (t) => {
  const { agent } = fixture(t, { turns: [], noQuotaData: true });
  await agent.status();
  assert.deepEqual(await agent.quota(), { kind: "unknown" });
});
test("stop replies cancelled on the wire", async (t) => {
  const { agent, data, events } = fixture(t, { turns: [[{ op: "permission" }]] });
  await agent.status();
  await agent.newSession();
  const run = agent.prompt("x");
  await waitFor(t, () => assert.ok(events.some((e) => e.type === "approval")));
  await agent.stop();
  assert.equal(await run, "cancelled");
  assert.ok(trace(data).some((line) => line.includes('"outcome":"cancelled"')));
});

test("permission details merge by tool id, limit raw text, and never infer an opaque command", async (t) => {
  const { agent, events } = fixture(t, {
    turns: [
      [
        { op: "tool", input: { command: "example --check" }, details: true },
        { op: "permission", title: "" },
      ],
      [
        { op: "tool", input: { command: "old" } },
        { op: "permission", input: { args: "x".repeat(20000) } },
      ],
      [{ op: "permission", title: "" }],
    ],
  });
  await agent.status();
  await agent.newSession();
  for (let i = 0; i < 3; i++) {
    events.length = 0;
    const run = agent.prompt("test");
    const approval = () => events.find((e) => e.type === "approval")?.approval;
    await waitFor(t, () => assert.ok(approval()));
    const item = approval();
    assert.ok(item);
    if (i === 0) {
      assert.equal(item.title, "写文件");
      assert.equal(item.toolKind, "execute");
      assert.equal(item.command, "example --check");
      assert.equal(item.rawInput, '{"command":"example --check"}');
      assert.deepEqual(item.paths, ["目录/文件"]);
      assert.deepEqual(item.diffs, [{ path: "目录/文件", oldText: "原文", newText: "新文" }]);
      assert.ok(events.some((e) => e.type === "tool" && e.command === item.command));
    } else if (i === 1) {
      assert.equal(item.command, undefined);
      assert.equal(item.rawInput?.length, 16384);
      assert.equal(item.rawInputTruncated, true);
    }
    assert.equal(item.detailsMissing, i === 2);
    agent.approve(item.requestId, "allow:1");
    await run;
  }
});
test("declared config groups, boolean, plan and context usage travel through the SDK", async (t) => {
  const { agent, events, data } = fixture(t, {
    turns: [[{ op: "plan" }, { op: "plan", done: true }, { op: "usage" }, { op: "config" }]],
  });
  const status = await agent.status();
  assert.equal(status.configOptions.find((o) => o.category === "mode")?.id, "permissions");
  assert.deepEqual(status.configOptions.find((o) => o.id === "flag")?._meta, { example: "test" });
  await agent.newSession();
  await assert.rejects(agent.setConfig({ permissions: "bypass" }), /unsupported_config/);
  await agent.setConfig({ effort: "high", flag: true });
  assert.equal(
    (await agent.status()).configOptions.find((o) => o.id === "flag")?.currentValue,
    true,
  );
  assert.ok(trace(data).includes("config effort high"));
  await agent.prompt("test");
  assert.equal(
    (await agent.status()).configOptions.some((o) => o.id === "flag"),
    false,
  );
  assert.ok(
    events.some((e) => e.type === "plan" && e.planId === "p" && e.steps[0]?.status === "completed"),
  );
  assert.ok(
    events.some(
      (e) => e.type === "usage" && e.usage.cost?.amount === 0.002 && e.usage.used === 150,
    ),
  );
});
test("file links require no embedded context, unsupported image is rejected before prompting", async (t) => {
  const { agent, data } = fixture(t, { turns: [[]], basic: true });
  const status = await agent.status();
  assert.equal(status.capabilities.file, true);
  assert.equal(status.capabilities.embeddedContext, false);
  await agent.newSession();
  await assert.rejects(
    agent.prompt("x", [{ type: "image", mimeType: "image/png", data: "AQ==" }]),
    /unsupported_image/,
  );
  assert.ok(!trace(data).includes("prompt"));
  await agent.prompt("x", [{ type: "file", path: "空 格.txt" }]);
  assert.ok(
    trace(data).some(
      (l) => l.includes('"type":"resource_link"') && l.includes(encodeURIComponent("空 格.txt")),
    ),
  );
});
