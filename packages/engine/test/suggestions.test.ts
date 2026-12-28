import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const textModels = { suggestion: { mode: "model", agentId: "test", modelId: "default" } } as const;
const create = (projectDir: string) =>
  ({
    type: "create",
    taskId: "t",
    text: "做一件事",
    commandId: "create",
    agentId: "test",
    projectDir,
    suggest: true,
  }) as const;
const query = (turnId: string) =>
  ({ type: "suggest_prompt", taskId: "t", turnId, revision: 1, empty: true }) as const;
test("native suggestion takes priority, stays out of replay and is never sent or resurrected after dismissal", async (t) => {
  const f = await fixture(
    t,
    {
      nativeSuggestions: true,
      turns: [
        [
          { op: "text", text: "完成" },
          { op: "suggestion", text: "再看下文档" },
        ],
        [],
      ],
    },
    3,
    undefined,
    { textModels },
  );
  await f.trust();
  await f.send(create(f.projectDir));
  const c = await f.wait("completed");
  const q = query(c.task.turnId);
  const result = await f.send(q);
  assert.ok(
    result.type === "suggest_prompt" && result.text === "再看下文档" && result.source === "native",
  );
  await f.send({ ...q, dismiss: true });
  assert.equal("text" in (await f.send({ ...q, revision: 2 })), false);
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
  assert.ok(!JSON.stringify(await f.send({ type: "events", after: 0 })).includes("再看下文档"));
  await f.send({ type: "send", taskId: "t", commandId: "next", text: "下一轮" });
  await f.wait("completed");
  assert.equal("text" in (await f.send(q)), false);
  assert.equal(trace(f.agentDir).filter((l) => l === "suggestions enabled").length, 1);
});

test("a changed draft cancels an in-flight fallback and a stale revision cannot request another one", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [[{ op: "text", text: "做好了" }]],
      readTurn: [
        { op: "wait", ms: 350 },
        { op: "text", text: "检查下结果" },
      ],
    },
    3,
    undefined,
    { textModels },
  );
  await f.trust();
  await f.send(create(f.projectDir));
  const c = await f.wait("completed");
  const q = query(c.task.turnId);
  const pending = f.send(q);
  await t.waitFor(() => assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 2));
  await f.send({ ...q, empty: false, revision: 2 });
  assert.equal("text" in (await pending), false);
  assert.equal("text" in (await f.send(q)), false);
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 2);
  assert.deepEqual(await f.conversation(), c);
});
for (const enabled of [true, false])
  test(`suggestions require explicit opt-in and a clean completion (enabled=${enabled})`, async (t) => {
    const f = await fixture(
      t,
      {
        turns: [[{ op: "question" }, { op: "text", text: "回答" }]],
        readTurn: [{ op: "text", text: "下一步检查" }],
      },
      3,
      undefined,
      enabled ? { textModels } : {},
    );
    await f.trust();
    await f.send(create(f.projectDir));
    const c = await f.wait("awaiting_answer");
    const q = query(c.task.turnId);
    assert.equal("text" in (await f.send(q)), false);
    const entry = c.entries.find((e) => e.kind === "question");
    assert.ok(entry);
    await f.send({
      type: "answer",
      taskId: "t",
      commandId: "answer",
      requestId: entry.question.requestId,
      answer: { name: "a" },
    });
    await f.wait("completed");
    const result = await f.send(q);
    assert.ok(result.type === "suggest_prompt");
    assert.equal(result.text, enabled ? "下一步检查" : undefined);
    assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, enabled ? 2 : 1);
  });
