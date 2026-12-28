import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AppSettings, contextInfo, type Entry, type Task, Turn } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { budget, handoff } from "../src/handoff.ts";
import { eligible } from "../src/idle.ts";
import { fixture } from "./fixture.ts";

const turn = Turn.parse({
  startedAt: 0,
  state: "completed",
  skipped: [],
  turnId: "r",
  taskId: "q",
  undone: false,
  undonePaths: [],
  usage: { used: 90, size: 100 },
});
test("闲置策略默认关闭，满八成、支持精简、没有正在等用户的事才启动", () => {
  const task = {
    state: "completed",
    commands: [{ name: "compact" }],
    sessionId: "session",
    permission: "ask",
    box: "active",
    updatedAt: 0,
  } as Task;
  const now = 30 * 60000;
  assert.equal(eligible(task, AppSettings.parse({}).idleCompaction, now, turn.usage), false);
  assert.equal(eligible(task, "halfHour", now, turn.usage), true);
  assert.equal(eligible(task, "twoHours", now, turn.usage), false);
  for (const item of [
    { ...task, state: "running" as const },
    { ...task, commands: [] },
    { ...task, planReady: "p" },
    { ...task, sideOf: "s" },
    { ...task, permission: "all" as const },
  ]) {
    assert.equal(eligible(item, "halfHour", now, turn.usage), false);
  }
  assert.equal(eligible(task, "halfHour", now, { size: 100, used: 79 }), false);
});
test("闲置到期只精简原会话一次，精简后占用仍高也不循环", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const f = await fixture(
    t,
    {
      compact: true,
      turns: [[{ op: "usage", used: 80, size: 100 }], [{ op: "usage", used: 87, size: 100 }]],
    },
    3,
    undefined,
    { idleCompaction: () => "halfHour" },
  );
  await f.trust();
  await f.create();
  const { task } = await f.wait("completed");
  assert.ok(task.sessionId);
  t.mock.timers.tick(29 * 60_000);
  assert.equal((await f.conversation()).turns.length, 1);
  t.mock.timers.tick(60_000);
  assert.equal((await f.conversation()).turns.length, 2);
  const result = await f.wait("completed");
  assert.equal(result.task.sessionId, task.sessionId);
  assert.ok(trace(f.agentDir).includes(`compact ${task.sessionId}`));
  t.mock.timers.tick(31 * 60_000);
  assert.equal((await f.conversation()).turns.length, 2);
});
test("短窗口与图片保留本次请求，未带走的回答可按页读取，清空后或撤回后不可取", () => {
  const visible: Entry[] = [
    {
      kind: "message",
      role: "assistant",
      entryId: "m",
      text: "甲".repeat(9000),
      turnId: "r",
      taskId: "q",
      at: 0,
    },
  ];
  const request = "用户".repeat(120);
  const h = handoff(visible, [{ turn, plan: { text: "" } }], request);
  assert.equal(h.text, request);
  assert.equal(
    budget({ ...turn, usage: { size: 1000, used: 10 } }, "图片", [
      { type: "image", data: "a".repeat(1024), mimeType: "image/png" },
    ]),
    0,
  );
  assert.equal(
    contextInfo(visible, [turn], h.omitted, 8192, "m").excerpts[0]?.text,
    "甲".repeat(808),
  );
  assert.equal(contextInfo(visible, [{ ...turn, undone: true }], h.omitted).skipped, 0);
  assert.equal(
    contextInfo(
      [
        ...visible,
        {
          kind: "divider",
          taskId: "q",
          turnId: "r",
          entryId: "x",
          at: 1,
          divider: "context_cleared",
        },
      ],
      [turn],
      h.omitted,
    ).skipped,
    0,
  );
  assert.equal(handoff(visible, [{ turn, plan: { text: "" } }], "/test").text, "/test");
});
test("交接翻页保留跨页字符和整页结尾，断开后不显示旧会话用量", () => {
  const text = `${"甲".repeat(8191)}📁${"乙".repeat(8191)}`;
  const message: Entry = {
    kind: "message",
    role: "assistant",
    entryId: "m",
    text,
    turnId: "r",
    taskId: "q",
    at: 0,
  };
  const read = (offset: number, session: string | null) =>
    contextInfo([message], [{ ...turn, sessionId: "old" }], ["m"], offset, "m", session);
  const first = read(0, "old");
  const last = read(8192, "old");
  assert.equal(first.used, 90);
  assert.equal(first.excerpts[0]?.more, true);
  assert.equal(last.excerpts[0]?.more, false);
  assert.equal(last.excerpts[0]?.text.startsWith("📁"), true);
  assert.equal(first.excerpts[0]?.text.concat(last.excerpts[0]?.text ?? ""), text);
  assert.equal(read(0, null).used, undefined);
  assert.equal(read(0, "new").size, undefined);
});
test("装不下时用户接着做会换会话并退回逐次询问，交接只暴露本任务略去的可见原文", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "text", text: `${"长文".repeat(10000)}结尾` },
        { op: "thought", text: "不可回读" },
      ],
      [{ op: "echo" }],
    ],
  });
  await f.trust();
  await f.create();
  const old = await f.wait("completed");
  using db = new DatabaseSync(join(f.root, "data", "engine.sqlite"));
  db.prepare(
    "UPDATE records SET body=json_set(body,'$.state','failed','$.reason','context_exhausted','$.permission','all') WHERE bucket='tasks' AND id='t'",
  ).run();
  await f.send({ type: "continue", taskId: "t", commandId: "go" });
  const result = await f.wait("completed");
  assert.equal(result.task.permission, "ask");
  assert.notEqual(result.task.sessionId, old.task.sessionId);
  const last = result.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(
    last?.kind === "message" && last.text.includes("结尾") && !last.text.includes("不可回读"),
  );
  await f.reopen();
  const info = await f.send({ type: "context_info", taskId: "t" });
  assert.ok(info.type === "context_info" && info.skipped === 1);
  const ref = info.excerpts[0]?.entryId;
  assert.ok(ref);
  const part = await f.send({ type: "context_info", taskId: "t", entryId: ref });
  assert.ok(part.type === "context_info" && part.excerpts[0]?.text.length === 8192);
  await f.send({ type: "clear_context", taskId: "t", commandId: "clear" });
  const empty = await f.send({ type: "context_info", taskId: "t", entryId: ref });
  assert.ok(empty.type === "context_info" && !empty.excerpts.length);
});
