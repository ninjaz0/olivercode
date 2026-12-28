import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const model = { mode: "model", agentId: "test", modelId: "default" } as const;
const request = {
  type: "generate_text",
  requestId: "1",
  purpose: "commit",
  input: "修正文档",
} as const;
const report = { type: "usage", from: 0, to: 8_640_000_000_000_000, bucket: "day" } as const;

test("text jobs require opt-in, isolate the session, reject sensitive paths and count one request across retries", async (t) => {
  const f = await fixture(t, {
    turns: [],
    readTurn: [{ op: "usage" }, { op: "text", text: "修正日期" }],
  });
  assert.deepEqual(await f.send(request), {
    type: "generate_text",
    requestId: "1",
    source: "local",
    text: "",
  });
  await f.engine.updateSettings({ textModels: { commit: model, speech: model } });
  for (const paths of [["sub/.env.local"], ["private.pem"], ["C:\\data\\id_rsa"]]) {
    const result = await f.send({ ...request, paths });
    assert.ok(result.type === "generate_text" && result.source === "local");
  }
  assert.deepEqual(trace(f.agentDir), []);
  const [a, b] = await Promise.all([f.send(request), f.send(request)]);
  assert.deepEqual(a, b);
  assert.ok(a.type === "generate_text" && a.source === "model" && a.text === "修正日期");
  assert.ok(trace(f.agentDir).includes('text-only {"tools":[]}'));
  assert.ok(trace(f.agentDir).includes("initial mode read"));
  await f.reopen();
  await f.engine.updateSettings({ textModels: { commit: model } });
  await f.send(request);
  assert.equal(trace(f.agentDir).filter((e) => e === "prompt").length, 1);
  const usage = await f.send(report);
  assert.ok(usage.type === "usage" && usage.completedTasks === 0);
  assert.deepEqual(usage.smallJobs, [
    {
      purpose: "commit",
      agentId: "test",
      modelId: "default",
      calls: 1,
      totalTokens: 0,
      unknownCalls: 1,
      costUsd: 0.002,
    },
  ]);
  assert.deepEqual(await f.send({ type: "tasks" }), { type: "tasks", tasks: [] });
});

test("a hand rename while a title is being generated wins even when it restores the original title", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [[], []],
      readTurn: [
        { op: "wait", ms: 350 },
        { op: "text", text: "迟到的标题" },
      ],
    },
    3,
    undefined,
    { textModels: { title: model, commit: model } },
  );
  await f.trust();
  await f.create();
  await t.waitFor(() => assert.ok(trace(f.agentDir).includes('text-only {"tools":[]}')));
  await f.send({ type: "rename", taskId: "t", commandId: "hand", title: "开始" });
  await f.send(request);
  const done = await f.wait("completed");
  assert.equal(done.task.title, "开始");
  assert.equal(done.task.titleEdited, true);
  assert.ok(!JSON.stringify(done).includes("迟到的标题"));
});
for (const op of ["tool", "timeout", "drift"] as const)
  test(`text-only failure keeps speech locally without retry: ${op}`, async (t) => {
    const f = await fixture(
      t,
      {
        turns: [],
        ignoreMode: op === "drift",
        readTurn: [
          op === "tool" ? { op: "tool" } : { op: "wait", ms: 4000 },
          { op: "text", text: "不能采纳" },
        ],
      },
      3,
      undefined,
      { textModels: { speech: model }, smallJobTimeoutMs: op === "timeout" ? 80 : 3000 },
    );
    const answer = await f.send({ ...request, purpose: "speech" });
    assert.deepEqual(answer, {
      type: "generate_text",
      requestId: "1",
      text: "修正文档",
      source: "local",
    });
    assert.ok(trace(f.agentDir).filter((e) => e === "prompt").length <= 1);
    if (op === "drift") assert.ok(!trace(f.agentDir).includes("prompt"));
  });

test("cheap mode uses the least expensive advertised priced model, no automatic provider retries", async (t) => {
  const { testingAgent } = await import("@olivercode/testing-agent");
  const { temporary } = await import("./fixture.ts");
  const { join } = await import("node:path");
  const existing = temporary(t);
  const dir = join(existing.root, "small");
  const agent = testingAgent(dir, {
    agentId: "claude",
    turns: [],
    modelIds: ["unpriced", "claude-haiku-4-5-20251001", "claude-haiku-5-5"],
    readTurn: [{ op: "text", text: "fix/title" }],
  });
  const f = await fixture(t, { turns: [] }, 3, existing, {
    agents: new Map([["claude", agent]]),
    textModels: { branch: { mode: "cheap" } },
  });
  await f.send({ type: "inspect", commandId: "inspect", agentId: "claude" });
  const result = await f.send({ ...request, purpose: "branch" });
  assert.ok(result.type === "generate_text" && result.text === "fix/title");
  assert.ok(trace(dir).includes("config model claude-haiku-5-5"));
  assert.equal(trace(dir).filter((l) => l === "prompt").length, 1);
});
