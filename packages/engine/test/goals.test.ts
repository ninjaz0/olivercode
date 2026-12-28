import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { EngineEvent, Goal } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const first = (projectDir: string) =>
  ({
    type: "create",
    commandId: "start",
    taskId: "t",
    agentId: "test",
    projectDir,
    text: "先检查",
    goal: { text: "表格整理好" },
  }) as const;
const resume = { type: "pause_goal", taskId: "t", commandId: "resume", paused: false } as const;
const pause = { ...resume, commandId: "pause", paused: true };
const set = {
  type: "set_goal",
  taskId: "t",
  commandId: "set",
  goal: { text: "换成新目标" },
} as const;
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function until(t: TestContext, f: Fixture, state: Goal["state"]) {
  await t.waitFor(async () => assert.equal((await f.conversation()).task.goal?.state, state), {
    timeout: 30000,
    interval: 15,
  });
  return f.conversation();
}
function prompts(f: Fixture) {
  return trace(f.agentDir).filter((l) => l === "prompt").length;
}

test("goal rounds own their backups, successful marker is never published, and a duplicate cannot resume", async (t) => {
  const f = await fixture(t, {
    turns: [
      [{ op: "text", text: "已看过" }],
      [{ op: "write", name: "one", text: "第一轮" }],
      [
        { op: "write", name: "two", text: "第二轮" },
        { op: "marker", value: "MET" },
      ],
    ],
  });
  await f.trust();
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  const begin = first(f.projectDir);
  await Promise.all([f.send(begin), f.send(begin)]);
  const final = await until(t, f, "met");
  assert.equal(final.task.state, "completed");
  assert.deepEqual(final.task.goal, { ...begin.goal, state: "met", round: 2, maxRounds: 10 });
  assert.deepEqual(
    final.turns.map((r) => r.goalRound),
    [undefined, 1, 2],
  );
  assert.ok(final.turns.every((r) => r.before && r.after && r.backedUpAt));
  assert.equal(prompts(f), 3);
  const assistant = events.flatMap((e) =>
    e.type === "entry" && e.entry.kind === "message" && e.entry.role === "assistant"
      ? [e.entry.text]
      : [],
  );
  assert.deepEqual(assistant, ["已看过"]);
  assert.ok(!JSON.stringify(await f.send({ type: "events", after: 0 })).includes("[[OC:"));
  const undo = await f.send({
    type: "undo",
    taskId: "t",
    turnId: final.task.turnId,
    commandId: "undo",
  });
  assert.ok(undo.type === "receipt" && undo.status === "done");
  assert.ok(existsSync(join(f.projectDir, "one")));
  assert.ok(!existsSync(join(f.projectDir, "two")));
  await f.reopen();
  await f.send(begin);
  assert.equal(prompts(f), 3);
});

test("no progress stops in two rounds, resuming resets allowance, explicit limit wins, removing clears it", async (t) => {
  const f = await fixture(t, {
    turns: [
      [],
      [{ op: "text", text: "仍然没有完成" }],
      [{ op: "text", text: "没有改动" }],
      [{ op: "write", name: "one", text: "做了" }],
      [{ op: "write", name: "two", text: "也做了" }],
      [{ op: "write", name: "three", text: "再做一点" }],
      [{ op: "marker", value: "MET" }],
    ],
  });
  await f.trust();
  await f.create();
  await f.wait("completed");
  const goal = { ...set, goal: { ...set.goal, maxRounds: 3 } };
  await Promise.all([f.send(goal), f.send(goal)]);
  const stuck = await until(t, f, "stuck");
  assert.equal(stuck.task.goal?.round, 2);
  assert.equal(prompts(f), 3);
  await f.reopen();
  await f.send(goal);
  await Promise.all([f.send(resume), f.send(resume)]);
  const limit = await until(t, f, "limit");
  assert.equal(prompts(f), 6);
  assert.equal(limit.task.goal?.round, 3);
  assert.deepEqual(
    limit.turns.map((r) => r.goalRound),
    [undefined, 1, 2, 1, 2, 3],
  );
  await f.send({ ...resume, commandId: "again" });
  assert.equal((await until(t, f, "met")).task.goal?.round, 1);
  await f.send({ ...set, commandId: "remove", goal: null });
  assert.equal((await f.conversation()).task.goal, undefined);
});

test("manual pause finishes only this round, a replacement cannot be satisfied by the old answer", async (t) => {
  const f = await fixture(t, {
    turns: [
      [],
      [{ op: "question" }],
      [{ op: "question" }, { op: "marker", value: "MET" }],
      [{ op: "marker", value: "MET" }],
    ],
  });
  await f.trust();
  await f.send(first(f.projectDir));
  const waiting = await f.wait("awaiting_answer");
  assert.equal(waiting.turns.at(-1)?.goalRound, 1);
  const answer = async (id: string) => {
    const question = (await f.conversation()).entries.findLast((e) => e.kind === "question");
    assert.ok(question?.kind === "question");
    await f.send({
      type: "answer",
      commandId: id,
      taskId: "t",
      requestId: question.question.requestId,
      answer: { name: "我来决定" },
    });
  };
  await f.send(pause);
  await answer("answer-a");
  const paused = await f.wait("completed");
  assert.equal(paused.task.goal?.state, "paused");
  assert.equal(paused.task.goal?.round, 1);
  assert.equal(prompts(f), 2);
  await f.reopen();
  await f.send(resume);
  await f.wait("awaiting_answer");
  await f.send(set);
  await answer("answer-b");
  const met = await until(t, f, "met");
  assert.equal(met.task.goal?.text, set.goal.text);
  assert.equal(met.task.goal?.round, 1);
  assert.equal(prompts(f), 4);
});

for (const scenario of [
  "quota_exhausted",
  "login_required",
  "failed",
  "stopped",
  "interrupted",
] as const)
  test(`a goal pauses on ${scenario}, even with global quota resume`, async (t) => {
    const f = await fixture(
      t,
      {
        turns: [
          [],
          [
            scenario === "quota_exhausted"
              ? { op: "limit", resetsAt: new Date(0).toISOString() }
              : scenario === "login_required"
                ? { op: "login" }
                : scenario === "failed"
                  ? { op: "crash" }
                  : { op: "permission" },
          ],
          [{ op: "marker", value: "MET" }],
        ],
      },
      1,
      undefined,
      { autoResumeQuota: true },
    );
    await f.trust();
    await f.send(first(f.projectDir));
    if (scenario === "stopped" || scenario === "interrupted") {
      await f.wait("awaiting_approval");
      assert.equal(prompts(f), 2);
      if (scenario === "stopped") await f.send({ type: "stop", commandId: "stop", taskId: "t" });
      else await f.reopen();
    }
    assert.equal((await f.wait(scenario)).task.goal?.state, "paused");
    await f.reopen();
    assert.equal((await f.conversation()).task.state, scenario);
    assert.equal(prompts(f), 2);
    await f.send(resume);
    assert.equal((await until(t, f, "met")).turns.length, 3);
  });

test("queued user messages run before a goal, vendor goal and mode slash commands never reach the peer", async (t) => {
  const f = await fixture(t, {
    noSteer: true,
    turns: [
      [{ op: "commands", names: ["goal", "/GOAL", "plan", "compact"] }, { op: "question" }],
      [{ op: "echo" }],
      [{ op: "marker", value: "MET" }],
    ],
  });
  await f.trust();
  await assert.rejects(
    f.send({ ...first(f.projectDir), text: " / GOAL run forever " }),
    /unsupported/,
  );
  await f.send(first(f.projectDir));
  const current = await f.wait("awaiting_answer");
  assert.deepEqual(
    current.task.commands.map((c) => c.name),
    ["compact"],
  );
  const text = "  / goal\n无限继续";
  for (const type of ["send", "steer"] as const)
    await assert.rejects(f.send({ type, commandId: type, taskId: "t", text }), /unsupported/);
  const next = {
    type: "enqueue",
    queueId: "q",
    when: "next_step",
    commandId: "q",
    taskId: "t",
    text: "优先做这件事",
  } as const;
  await assert.rejects(f.send({ ...next, text }), /unsupported/);
  await f.send(next);
  await assert.rejects(
    f.send({ type: "edit_queued", taskId: "t", queueId: "q", commandId: "edit", text }),
    /unsupported/,
  );
  const question = current.entries.find((e) => e.kind === "question");
  assert.ok(question?.kind === "question");
  await f.send({
    type: "answer",
    commandId: "answer",
    taskId: "t",
    requestId: question.question.requestId,
    answer: { name: "好" },
  });
  const met = await until(t, f, "met");
  assert.deepEqual(
    met.turns.map((r) => r.goalRound),
    [undefined, undefined, 1],
  );
  assert.ok(
    met.entries.some((e) => e.kind === "message" && e.role === "assistant" && e.text === next.text),
  );
});

test("a goal still waiting for the folder yields its place to a user message and never prompts twice", async (t) => {
  const f = await fixture(
    t,
    { turns: [[], [{ op: "question" }], [{ op: "echo" }], [{ op: "marker", value: "MET" }]] },
    1,
  );
  await f.trust();
  await f.create();
  await f.wait("completed");
  await f.create("blocker");
  await f.wait("awaiting_answer", "blocker");
  await f.send(set);
  const queued = await f.wait("queued");
  assert.equal(queued.task.waitingFor, "blocker");
  assert.equal(queued.turns.at(-1)?.goalRound, 1);
  const user = {
    type: "enqueue",
    taskId: "t",
    queueId: "q",
    commandId: "q",
    text: "用户优先",
    when: "next_step",
  } as const;
  await Promise.all([f.send(user), f.send(user)]);
  const replaced = await f.conversation();
  assert.equal(replaced.turns[1]?.reason, "superseded");
  assert.equal(replaced.turns.at(-1)?.goalRound, undefined);
  assert.deepEqual(replaced.queue, []);
  await f.send({ type: "stop", taskId: "blocker", commandId: "stop" });
  const final = await until(t, f, "met");
  assert.equal(final.task.goal?.round, 1);
  assert.equal(prompts(f), 4);
  assert.ok(
    final.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text === user.text,
    ),
  );
});

test("a paused waiting round is never started when the folder becomes free", async (t) => {
  const f = await fixture(t, { turns: [[], [{ op: "question" }]] }, 1);
  await f.trust();
  await f.create();
  await f.wait("completed");
  await f.create("blocker");
  await f.wait("awaiting_answer", "blocker");
  await f.send(set);
  await f.send(pause);
  await f.send({ type: "stop", taskId: "blocker", commandId: "stop" });
  const result = await f.wait("stopped");
  assert.equal(result.task.goal?.state, "paused");
  assert.equal(result.task.goal?.round, 0);
  assert.equal(prompts(f), 2);
});

test("an explicit empty meter pauses on success and blocks an extra prompt on resume", async (t) => {
  const f = await fixture(t, { turns: [[], []], usedPercent: 100 });
  await f.trust();
  const start = first(f.projectDir);
  await f.send(start);
  const result = await until(t, f, "paused");
  assert.equal(result.task.state, "completed");
  assert.equal(result.turns.length, 1);
  assert.equal(prompts(f), 1);
  const search = await f.send({ type: "search", text: start.goal.text });
  assert.ok(search.type === "search" && search.hits[0]?.taskId === "t");
  await f.send(resume);
  assert.equal((await f.wait("quota_exhausted")).task.goal?.state, "paused");
  assert.equal(prompts(f), 1);
  await f.send({ type: "delete", commandId: "delete", taskId: "t" });
  assert.deepEqual(await f.send({ type: "search", text: start.goal.text }), {
    type: "search",
    hits: [],
  });
});
