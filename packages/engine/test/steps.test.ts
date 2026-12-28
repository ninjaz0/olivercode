import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AppSettings, type EngineEvent } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

const day = 86400000;

test("old tool payloads expire in pages, including replay, independently of conversation and files", async (t) => {
  assert.equal(AppSettings.parse({}).keepStepsDays, 0);
  assert.throws(() => AppSettings.parse({ keepStepsDays: 31 }));
  const f = await fixture(
    t,
    {
      turns: [
        [
          ...Array.from({ length: 34 }, (_, i) => ({
            op: "tool" as const,
            toolId: String(i),
            status: "completed" as const,
            details: true,
            input: { command: "operation private-payload", args: "x".repeat(2048) },
          })),
          { op: "tool", input: { command: "operation private-payload" } },
          {
            op: "permission",
            toolId: "review",
            kind: "edit",
            input: { content: "同意的内容" },
            diffs: ["ok"],
          },
          { op: "write", name: "文件", text: "甲\r\n乙\n" },
          { op: "usage" },
          { op: "markdown", text: "步骤" },
          { op: "text", text: "结果" },
        ],
      ],
    },
    3,
    undefined,
    { keepBackupsDays: 0 },
  );
  await f.trust();
  await f.create();
  const waiting = await f.wait("awaiting_approval");
  const pending = waiting.entries.find((e) => e.kind === "approval");
  assert.ok(pending);
  await f.send({
    type: "approve",
    taskId: "t",
    commandId: "a",
    requestId: pending.approval.requestId,
    optionId: "allow:1",
  });
  const before = await f.wait("completed");
  const id = { taskId: "t", turnId: before.task.turnId };
  const changes = await f.send({ type: "changes", ...id });
  const search = await f.send({ type: "search", text: "写文件" });
  assert.ok(search.type === "search" && search.hits.length);
  assert.ok(
    before.entries.some((e) => e.kind === "tool" && e.rawInput?.includes("private-payload")),
  );
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 45 * day);
  await f.send({ type: "cleanup", commandId: "disabled" });
  assert.deepEqual(await f.conversation(), before);
  await f.engine.updateSettings({ keepStepsDays: 90 });
  assert.deepEqual(await f.conversation(), before);
  const emitted: EngineEvent[] = [];
  f.engine.subscribe((e) => emitted.push(e));
  await f.engine.updateSettings({ keepStepsDays: 30 });
  const after = await f.conversation();
  const tools = after.entries.filter((e) => e.kind === "tool");
  assert.ok(tools.length >= 35);
  assert.ok(tools.every((e) => e.trimmed && !e.command && !e.rawInput && !e.diffs.length));
  assert.deepEqual(tools[0]?.diffLines, [{ path: "目录/文件", oldLines: 1, newLines: 1 }]);
  assert.ok(tools.some((e) => e.diffLines?.some((d) => d.newLines === 2)));
  assert.deepEqual(
    after.entries.filter((e) => e.kind !== "tool"),
    before.entries.filter((e) => e.kind !== "tool"),
  );
  assert.deepEqual(after.turns, before.turns);
  assert.deepEqual(after.task, before.task);
  assert.deepEqual(await f.send({ type: "changes", ...id }), changes);
  assert.deepEqual(await f.send({ type: "search", text: "写文件" }), search);
  await f.send({ type: "cleanup", commandId: "repeat" });
  assert.equal(emitted.filter((e) => e.type === "entry").length, tools.length);
  clock.mock.restore();
  await f.reopen();
  const replay = await f.send({ type: "events", after: 0, limit: 1000 });
  assert.ok(replay.type === "events");
  assert.ok(!JSON.stringify(replay.events).includes("private-payload"));
  assert.deepEqual((await f.conversation()).entries, after.entries);
  await f.send({ type: "branch", taskId: "t", commandId: "new", newTaskId: "b" });
  assert.ok(
    (await f.conversation("b")).entries.some((e) => e.kind === "message" && e.text === "结果"),
  );
  assert.ok(existsSync(join(f.projectDir, "文件")));
  await f.send({ type: "undo", ...id, commandId: "undo" });
  assert.ok(!existsSync(join(f.projectDir, "文件")));
});

test("waiting tasks keep their steps, startup trims them once stopped", async (t) => {
  const f = await fixture(
    t,
    { turns: [[{ op: "tool", details: true, status: "completed" }, { op: "question" }]] },
    3,
    undefined,
    { keepStepsDays: 30 },
  );
  await f.trust();
  await f.create();
  const before = await f.wait("awaiting_answer");
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 91 * day);
  await f.engine.updateSettings({ keepStepsDays: 90 });
  assert.deepEqual((await f.conversation()).entries, before.entries);
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
  await f.wait("stopped");
  await f.reopen();
  await t.waitFor(
    async () =>
      assert.ok((await f.conversation()).entries.some((e) => e.kind === "tool" && e.trimmed)),
    { timeout: 20_000 },
  );
  clock.mock.restore();
});

test("changing retention interrupts a sweep between pages, a later sweep repairs old replay entries", async (t) => {
  const f = await fixture(t, {
    turns: [
      Array.from({ length: 24 }, (_, i) => ({
        op: "tool" as const,
        toolId: String(i),
        status: "completed" as const,
        input: { command: "cleanup payload" },
      })),
    ],
  });
  await f.trust();
  await f.create();
  await f.wait("completed");
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 31 * day);
  let stop: Promise<void> | undefined;
  const unsubscribe = f.engine.subscribe((e) => {
    if (e.type === "entry" && e.entry.kind === "tool" && e.entry.trimmed)
      stop ??= f.engine.updateSettings({ keepStepsDays: 0 });
  });
  await f.engine.updateSettings({ keepStepsDays: 30 });
  await stop;
  unsubscribe();
  const partial = (await f.conversation()).entries.filter((e) => e.kind === "tool");
  assert.ok(partial.some((e) => e.trimmed) && partial.some((e) => !e.trimmed));
  await f.reopen();
  await f.engine.updateSettings({ keepStepsDays: 30 });
  assert.ok((await f.conversation()).entries.every((e) => e.kind !== "tool" || e.trimmed));
  assert.ok(
    !JSON.stringify(await f.send({ type: "events", after: 0, limit: 1000 })).includes(
      "cleanup payload",
    ),
  );
  clock.mock.restore();
});

test("estimate yields between pages, cancels without a partial total, and matches only the steps cleanup can really trim", async (t) => {
  const step = {
    op: "tool",
    status: "completed",
    details: true,
    input: { command: "大段原文".repeat(256) },
  } as const;
  const f = await fixture(t, {
    turns: [
      Array.from({ length: 37 }, (_, i) => ({ ...step, toolId: String(i) })),
      [step, { op: "crash" }],
      [step, { op: "question" }],
    ],
  });
  await f.trust();
  await f.create();
  const before = await f.wait("completed");
  const tools = before.entries.filter((e) => e.kind === "tool");
  assert.equal(tools.length, 37);
  await f.create("failed");
  const failed = await f.wait("failed", "failed");
  await f.create("pending");
  const pending = await f.wait("awaiting_answer", "pending");
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 45 * day);
  const query = { type: "step_estimate", requestId: "preview" } as const;
  const never = await f.send(query);
  assert.ok(
    never.type === "step_estimate" && never.count === 0 && never.days === 0 && !never.oldestAt,
  );
  const far = await f.send({ ...query, days: 90 });
  assert.ok(far.type === "step_estimate" && far.count === 0 && !far.bytes);
  const events: EngineEvent[] = [];
  const off = f.engine.subscribe((e) => events.push(e));
  const running = f.send({ ...query, days: 30 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const stop = await f.send({ type: "cancel_step_estimate", requestId: query.requestId });
  assert.ok(stop.type === "cancel_step_estimate" && stop.cancelled);
  const cancelled = await running;
  assert.ok(
    cancelled.type === "step_estimate" &&
      cancelled.cancelled &&
      !cancelled.count &&
      !cancelled.bytes,
  );
  const actual = await f.send({ ...query, days: 30 });
  assert.ok(actual.type === "step_estimate" && !actual.cancelled && actual.bytes > 0);
  assert.equal(actual.count, tools.length);
  assert.equal(actual.oldestAt, Math.min(...tools.map((s) => s.at)));
  assert.deepEqual(await f.conversation(), before);
  assert.deepEqual(events, []);
  off();
  await f.engine.updateSettings({ keepStepsDays: 30 });
  const trimmed = (await f.conversation()).entries.filter((e) => e.kind === "tool" && e.trimmed);
  assert.equal(trimmed.length, actual.count);
  assert.equal(
    actual.bytes,
    Buffer.byteLength(JSON.stringify(tools)) - Buffer.byteLength(JSON.stringify(trimmed)),
  );
  assert.deepEqual((await f.conversation("failed")).entries, failed.entries);
  assert.deepEqual((await f.conversation("pending")).entries, pending.entries);
  const after = await f.send(query);
  assert.ok(after.type === "step_estimate" && after.days === 30 && after.count === 0);
  clock.mock.restore();
});
