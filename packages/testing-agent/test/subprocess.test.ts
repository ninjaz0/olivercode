import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { AgentEvent } from "@olivercode/agents";
import { type Script, testingAgent, trace } from "../src/index.ts";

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
  await t.waitFor(() => assert.ok(events.some((e) => e.type === "approval")));
  const event = events.find((e) => e.type === "approval");
  assert.deepEqual(event?.approval.options[0], {
    optionId: "allow:1",
    name: "仅这一次",
    kind: "allow_once",
  });
  assert.throws(() => agent.approve(event?.approval.requestId ?? "", "bogus"));
  await agent.steer("补一句");
  agent.approve(event?.approval.requestId ?? "", "allow:1");
  await t.waitFor(() => assert.ok(events.some((e) => e.type === "question")));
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
  await t.waitFor(() => assert.ok(events.some((e) => e.type === "approval")));
  await agent.stop();
  assert.equal(await run, "cancelled");
  assert.ok(trace(data).some((line) => line.includes('"outcome":"cancelled"')));
});
