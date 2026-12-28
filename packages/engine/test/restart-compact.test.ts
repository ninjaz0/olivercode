import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { AppSettings } from "@olivercode/contracts";
import { type Script, type Step, trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const queued = {
  type: "enqueue",
  commandId: "en",
  queueId: "first",
  taskId: "t",
  when: "next_turn",
  text: "发这条",
} as const;
async function ready(
  t: TestContext,
  compactTurn: Step[],
  extra: Partial<Script> = {},
  enabled = () => true,
  used = 85,
) {
  const f = await fixture(
    t,
    {
      compact: true,
      turns: [
        [{ op: "usage", used, size: 100 }, { op: "late" }],
        compactTurn,
        [{ op: "echo" }],
        [{ op: "echo" }],
      ],
      ...extra,
    },
    3,
    undefined,
    { resumeAfterRestart: () => true, compactQueueOnRestart: enabled },
  );
  await f.trust();
  await f.create();
  await t.waitFor(async () => assert.equal((await f.conversation()).turns[0]?.usage?.used, used), {
    timeout: 15000,
  });
  await f.send(queued);
  await f.send({ ...queued, queueId: "more", commandId: "another", text: "别发这条" });
  return f;
}
const prompts = (dir: string) => trace(dir).filter((l) => l === "prompt").length;

test("a clean restart first compacts the same full session, then consumes only the unchanged head once", async (t) => {
  const f = await ready(t, [{ op: "usage", used: 12, size: 100 }]);
  const session = (await f.conversation()).task.sessionId;
  assert.ok(session);
  await f.reopen();
  await t.waitFor(async () => assert.equal((await f.conversation()).turns.length, 3), {
    timeout: 15000,
  });
  const c = await f.wait("completed");
  assert.equal(c.task.sessionId, session);
  assert.equal(c.queue.length, 1);
  assert.ok(c.queue[0]?.paused && c.queue[0].text === "别发这条");
  assert.ok(trace(f.agentDir).includes(`compact ${session}`));
  assert.equal(prompts(f.agentDir), 3);
  const entry = c.entries.findIndex(
    (e) => e.kind === "message" && e.role === "user" && e.text === queued.text,
  );
  const compacted = c.entries.findIndex(
    (e) => e.kind === "divider" && e.divider === "context_compacted",
  );
  assert.ok(compacted > 0 && entry > compacted);
  const log = await f.send({ type: "prompt_history" });
  assert.ok(log.type === "prompt_history");
  assert.deepEqual(
    log.items.map((m) => m.text),
    [queued.text, "开始"],
  );
  await f.send(queued);
  await f.reopen();
  assert.equal(prompts(f.agentDir), 3);
  assert.equal((await f.conversation()).queue.length, 1);
});

for (const situation of [
  "disabled",
  "plenty",
  "unsupported",
  "vanished",
  "failed",
  "changed",
  "quit",
  "stop",
  "disabled-later",
] as const)
  test(`restarting with a queue does not auto-deliver after ${situation}`, async (t) => {
    assert.equal(AppSettings.parse({}).compactQueueOnRestart, false);
    let enabled = situation !== "disabled";
    const hold = ["changed", "stop", "disabled-later", "quit"].includes(situation);
    const f = await ready(
      t,
      situation === "failed" ? [{ op: "crash" }] : hold ? [{ op: "question" }] : [],
      { compact: situation !== "unsupported", hideCompactOnResume: situation === "vanished" },
      () => enabled,
      situation === "plenty" ? 84 : 90,
    );
    await f.reopen();
    if (hold) {
      const c = await f.wait("awaiting_answer");
      const question = c.entries.find((e) => e.kind === "question");
      assert.ok(question?.kind === "question");
      await assert.rejects(
        f.send({ type: "send_queued", queueId: "first", taskId: "t", commandId: "rush" }),
        /task_busy/,
      );
      if (situation === "quit") {
        await f.reopen();
        await f.wait("interrupted");
      } else if (situation === "stop") {
        await f.send({ type: "stop", taskId: "t", commandId: "stop" });
        await f.wait("stopped");
      } else {
        if (situation === "changed")
          await f.send({
            type: "edit_queued",
            queueId: "first",
            taskId: "t",
            commandId: "edit",
            text: "变了",
          });
        else enabled = false;
        await f.send({
          type: "answer",
          taskId: "t",
          commandId: "answer",
          requestId: question.question.requestId,
          answer: { name: "确认" },
        });
        await f.wait("completed");
      }
    } else if (situation === "unsupported") {
      assert.equal((await f.wait("interrupted")).task.reason, "compact_unsupported");
    } else if (situation === "vanished" || situation === "failed") await f.wait("failed");
    else await f.wait("completed");
    const messages = (await f.conversation()).queue;
    assert.equal(messages.length, 2);
    assert.ok(messages.every((m) => m.paused));
    assert.equal(messages[0]?.text, situation === "changed" ? "变了" : queued.text);
    await f.reopen();
    assert.deepEqual((await f.conversation()).queue, messages);
    assert.equal(
      prompts(f.agentDir),
      situation === "unsupported" || situation === "vanished" ? 1 : 2,
    );
    assert.equal(
      trace(f.agentDir).some((l) => l.startsWith("compact ")),
      hold || situation === "failed",
    );
  });

test("quit in a manual compact resumes the compact once, not an unrelated continuation or an endless series of compacts", async (t) => {
  const f = await fixture(
    t,
    {
      compact: true,
      turns: [[], [{ op: "late" }], [{ op: "late" }], [{ op: "echo" }]],
    },
    3,
    undefined,
    { resumeAfterRestart: () => true, compactQueueOnRestart: () => true },
  );
  await f.trust();
  await f.create();
  await f.wait("completed");
  await f.send({ type: "compact", taskId: "t", commandId: "compact" });
  await t.waitFor(() => assert.equal(prompts(f.agentDir), 2), { timeout: 15000 });
  await f.send(queued);
  await f.reopen();
  await t.waitFor(() => assert.equal(prompts(f.agentDir), 3), { timeout: 15000 });
  await f.reopen();
  const c = await f.wait("interrupted");
  assert.equal(c.turns.length, 3);
  assert.ok(c.queue[0]?.paused);
  assert.equal(trace(f.agentDir).filter((line) => line.startsWith("compact ")).length, 2);
});

test("a compact that still reports a full context keeps the queue paused", async (t) => {
  const f = await ready(t, [{ op: "usage", used: 97, size: 100 }]);
  await f.reopen();
  await f.wait("completed");
  await f.reopen();
  assert.equal(prompts(f.agentDir), 2);
  assert.ok((await f.conversation()).queue[0]?.paused);
});
