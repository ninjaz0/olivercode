import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { EngineEvent } from "@olivercode/contracts";
import { Snapshots } from "@olivercode/snapshots";
import { trace } from "@olivercode/testing-agent";
import { fixture, gitPath } from "./fixture.ts";

const skip = { type: "skip_backup", taskId: "t", commandId: "skip" } as const;
const next = { type: "send", taskId: "t", commandId: "next", text: "下一轮" } as const;

test("skipping detaches a late snapshot, keeps the parent turn and receipt, and never replays a goal", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "write", name: "a", text: "新内容" }], []] });
  await f.trust();
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const take = Snapshots.prototype.take;
  const mock = t.mock.method(
    Snapshots.prototype,
    "take",
    async function (this: Snapshots, options: Parameters<typeof take>[0]) {
      const snapshot = await take.call(this, options);
      pending.resolve();
      await release.promise;
      return snapshot;
    },
  );
  await f.send({
    type: "create",
    taskId: "t",
    agentId: "test",
    projectDir: f.projectDir,
    commandId: "c",
    text: "开始",
    goal: { text: "目标" },
  });
  await pending.promise;
  assert.equal((await f.conversation()).task.backingUp, true);
  const [a, b] = await Promise.all([f.send(skip), f.send(skip)]);
  assert.deepEqual(a, b);
  assert.ok(a.type === "receipt" && a.status === "done");
  const done = await f.wait("completed");
  assert.equal(done.task.backupSkipped, "user");
  assert.equal(done.task.backingUp, undefined);
  assert.equal(done.task.goal?.state, "paused");
  const turn = done.turns[0];
  assert.ok(turn?.noBackup);
  assert.equal(turn.before, undefined);
  assert.equal(turn.after, undefined);
  assert.equal(turn.backedUpAt, undefined);
  assert.equal(readFileSync(join(f.projectDir, "a"), "utf8"), "新内容");
  assert.equal(mock.mock.callCount(), 1);
  await assert.rejects(f.send({ ...skip, commandId: "late" }), /backup_not_running/);
  assert.deepEqual(
    await f.send({ type: "undo", taskId: "t", turnId: turn.turnId, commandId: "undo" }),
    {
      type: "receipt",
      commandId: "undo",
      taskId: "t",
      status: "failed",
      error: "snapshots_unavailable",
    },
  );
  await assert.rejects(
    f.send({ type: "undo_preview", taskId: "t", turnId: turn.turnId }),
    /snapshots_unavailable/,
  );
  release.resolve();
  mock.mock.restore();
  await f.reopen();
  assert.deepEqual(await f.send(skip), a);
  assert.deepEqual(await f.conversation(), done);
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 1);
  await f.send(next);
  const regular = (await f.wait("completed")).turns.at(-1);
  assert.ok(regular?.before && regular.after && !regular.noBackup);
});

test("initial scan deadline never needs a response from the scanner, two misses skip that folder only", async (t) => {
  const f = await fixture(t, { turns: [[], [], []] }, 1, undefined, { backupTimeoutMs: 100 });
  await f.trust();
  const store = await Snapshots.open({
    root: f.projectDir,
    dataDir: join(f.root, "mock-store"),
    gitPath,
  });
  t.mock.method(Snapshots, "open", async () => store);
  const take = t.mock.method(Snapshots.prototype, "take", () => new Promise<never>(() => {}));
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  for (const id of ["t", "second", "third"]) {
    await f.create(id);
    const result = await f.wait("completed", id);
    assert.equal(result.task.backupSkipped, id === "third" ? "repeated" : "timeout");
    assert.ok(result.turns[0]?.noBackup);
  }
  assert.equal(take.mock.callCount(), 2);
  const other = join(f.root, "other");
  mkdirSync(other);
  await f.trust(other);
  await f.create("other", other);
  assert.equal((await f.wait("completed", "other")).task.backupSkipped, "timeout");
  assert.equal(take.mock.callCount(), 3);
  const third = events.filter((e) => e.type === "task" && e.task.taskId === "third");
  assert.ok(!third.some((e) => e.type === "task" && e.task.backingUp));
  assert.ok(
    third.some(
      (e) => e.type === "task" && e.task.backupSkipped === "repeated" && !e.task.sessionId,
    ),
  );
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 4);
});

test("only wholly oversized backups count and changing the size limit lifts the waiting period", async (t) => {
  const f = await fixture(t, { turns: [[], [], [], [], []] }, 1, undefined, { maxFileBytes: 3 });
  await f.trust();
  writeFileSync(join(f.projectDir, "big"), "abcd");
  for (const id of ["a", "b"]) {
    await f.create(id);
    const { turns } = await f.wait("completed", id);
    assert.equal(turns[0]?.backupSkipped, "too_large");
    assert.equal(turns[0]?.skipped[0]?.reason, "too_large");
  }
  await f.reopen();
  await f.create();
  assert.equal((await f.wait("completed")).task.backupSkipped, "repeated");
  await f.engine.updateSettings({ maxFileBytes: 5 });
  await f.send(next);
  const resumed = await f.wait("completed");
  assert.ok(resumed.turns.at(-1)?.before);
  assert.equal(resumed.task.backupSkipped, undefined);
  await f.engine.updateSettings({ maxFileBytes: 3 });
  writeFileSync(join(f.projectDir, "small"), "ok");
  await f.send({ ...next, commandId: "partial" });
  const partial = (await f.wait("completed")).turns.at(-1);
  assert.ok(partial?.before && partial.after && !partial.noBackup);
  assert.equal(partial.skipped[0]?.reason, "too_large");
});

for (const action of ["skip", "stop", "timeout"] as const)
  test(`a missing scan completion on ${action} closes progress once and ignores late updates`, async (t) => {
    const f = await fixture(
      t,
      { turns: [[]] },
      3,
      undefined,
      action === "timeout" ? { backupTimeoutMs: 150 } : {},
    );
    await f.trust();
    const store = await Snapshots.open({
      root: f.projectDir,
      dataDir: join(f.root, "mock-store"),
      gitPath,
    });
    t.mock.method(Snapshots, "open", async () => store);
    const started = Promise.withResolvers<() => void>();
    const step = { phase: "before", files: 2, bytes: 1234, cached: 0, done: false } as const;
    t.mock.method(
      Snapshots.prototype,
      "take",
      (options: Parameters<typeof Snapshots.prototype.take>[0]) => {
        options?.onProgress?.(step);
        started.resolve(() => options?.onProgress?.({ ...step, files: 3 }));
        return new Promise<never>(() => {});
      },
    );
    const events: EngineEvent[] = [];
    f.engine.subscribe((e) => events.push(e));
    await f.create();
    const late = await started.promise;
    if (action === "skip") await f.send(skip);
    if (action === "stop") await f.send({ type: "stop", commandId: "stop", taskId: "t" });
    await f.wait(action === "stop" ? "stopped" : "completed");
    late();
    assert.deepEqual(
      events.filter((e) => e.type === "snapshot_progress").map((e) => e.progress),
      [step, { ...step, done: true }],
    );
    assert.equal(trace(f.agentDir).filter((e) => e === "prompt").length, action === "stop" ? 0 : 1);
  });

test("an immediate skip on the first backup event can start without opening a scanner", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  const open = t.mock.method(Snapshots, "open", async () => {
    throw new Error("unexpected open");
  });
  let response: ReturnType<typeof f.send> | undefined;
  f.engine.subscribe((e) => {
    if (e.type === "task" && e.task.backingUp) response ??= f.send(skip);
  });
  await f.create();
  const result = await f.wait("completed");
  assert.deepEqual(await response, {
    type: "receipt",
    taskId: "t",
    commandId: "skip",
    status: "done",
  });
  assert.equal(open.mock.callCount(), 0);
  assert.equal(result.turns[0]?.backupSkipped, "user");
  assert.equal(trace(f.agentDir).filter((e) => e === "prompt").length, 1);
});
