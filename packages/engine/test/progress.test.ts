import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { AgentEvent } from "@olivercode/agents";
import { Approval, type EngineEvent, type Step, Task, Turn } from "@olivercode/contracts";
import { Snapshots } from "@olivercode/snapshots";
import { Ledger } from "../src/ledger.ts";
import { sqlite } from "../src/store.ts";
import { fixture, temporary } from "./fixture.ts";

function running(t: TestContext) {
  const { root, cleanup } = temporary(t);
  const db = sqlite(join(root, "engine.sqlite"), () => {});
  cleanup.defer(() => db.close());
  const ledger = new Ledger(db);
  const identity = { taskId: "t", turnId: "u", state: "running" };
  db.transaction(() => {
    ledger.saveTask(
      Task.parse({
        ...identity,
        title: "整理",
        agentId: "test",
        projectDir: root,
        workDir: root,
        createdAt: 1,
        updatedAt: 1,
        quota: { kind: "unknown" },
      }),
    );
    ledger.saveTurn({
      turn: Turn.parse({ ...identity, startedAt: 1, undone: false, skipped: [] }),
      plan: { text: "整理" },
    });
  });
  const emit = (event: AgentEvent) => ledger.agentEvent("t", "u", event);
  return { db, ledger, emit };
}

test("step times survive full plan updates without crossing edits, duplicates, or plan IDs", (t) => {
  const { db, ledger, emit } = running(t);
  let at = 0;
  t.mock.method(Date, "now", () => at);
  function plan(time: number, steps: Step[], planId?: string) {
    at = time;
    emit({ type: "plan", steps, planId });
    const stored = ledger.turn("t", "u").turn.steps;
    const entry = db.all("entries", "t").find((e) => e.kind === "plan" && e.planId === planId);
    assert.ok(entry?.kind === "plan" && !entry.removed);
    assert.deepEqual(entry.steps, stored);
    const event = db.replay(0, 100).at(-1);
    assert.ok(event?.type === "turn");
    assert.deepEqual(event.turn.steps, stored);
    return stored?.map((s) => [s.startedAt, s.endedAt]);
  }
  const step = (content: string, status: Step["status"]): Step => ({
    content,
    status,
    priority: "high",
  });
  const a = step("整理", "in_progress"),
    b = step("核对", "pending");
  const done = step("整理", "completed"),
    direct = step("核对", "completed");
  const pending = [undefined, undefined];
  assert.deepEqual(plan(10, [{ ...a, startedAt: 1, endedAt: 2 }, b]), [[10, undefined], pending]);
  assert.deepEqual(plan(20, [a, direct]), [
    [10, undefined],
    [undefined, 20],
  ]);
  assert.deepEqual(plan(30, [step("新建", "pending"), direct, done]), [
    pending,
    [undefined, 20],
    [10, 30],
  ]);
  assert.deepEqual(plan(40, [step("其他", "completed"), done]), [
    [undefined, 40],
    [10, 30],
  ]);
  assert.deepEqual(plan(50, [done, done]), [
    [undefined, 50],
    [10, 30],
  ]);
  assert.deepEqual(plan(60, [b, b, done]), [pending, pending, [undefined, 60]]);
  assert.deepEqual(plan(70, [b, b, done], "new"), [pending, pending, [undefined, 70]]);
  emit({ type: "plan", planId: "new", steps: [], removed: true });
  assert.deepEqual(plan(80, [b, b, done], "new"), [pending, pending, [undefined, 80]]);
  assert.deepEqual(plan(90, [a], "new"), [[90, undefined]]);
  assert.deepEqual(plan(100, [step("替换", "completed")], "new"), [[undefined, 100]]);
});

for (const state of ["stopped", "failed"] as const)
  test(`an unfinished step keeps only its start after a ${state} turn`, async (t) => {
    const f = await fixture(t, {
      turns: [[{ op: "plan" }, { op: state === "stopped" ? "permission" : "crash" }]],
    });
    await f.trust();
    await f.create();
    if (state === "stopped") {
      const waiting = await f.wait("awaiting_approval");
      assert.equal(waiting.task.pendingUnclear, "action");
      await f.send({ type: "stop", taskId: "t", commandId: "stop" });
    }
    const result = await f.wait(state);
    assert.equal(result.task.pendingUnclear, undefined);
    const turn = result.turns[0];
    assert.ok(turn?.endedAt && turn.steps?.[0]?.startedAt);
    assert.equal(turn.steps[0].endedAt, undefined);
    await f.reopen();
    assert.deepEqual((await f.conversation()).turns[0]?.steps, turn.steps);
  });

test("the task summary describes only the first outstanding request and preserves its title", (t) => {
  const { db, ledger, emit } = running(t);
  const ask = (requestId: string, toolKind: string, detailsMissing: boolean) =>
    emit({
      type: "approval",
      approval: Approval.parse({
        requestId,
        status: "pending",
        title: requestId,
        toolKind,
        detailsMissing,
        options: [],
      }),
    });
  function check(title?: string, unclear?: Task["pendingUnclear"]) {
    const task = ledger.task("t");
    const latest = db.replay(0, 100).findLast((event) => event.type === "task");
    assert.deepEqual(latest?.task, task);
    assert.equal(task.pending, title);
    assert.equal(task.pendingUnclear, unclear);
  }
  ask("命令标题", "execute", true);
  ask("编辑标题", "edit", true);
  emit({
    type: "question",
    question: { requestId: "q", message: "哪个文件？", status: "pending", schema: {} },
  });
  ask("完整命令", "execute", false);
  check("命令标题", "command");
  emit({ type: "cancel_request", requestId: "命令标题" });
  check("编辑标题", "action");
  emit({ type: "cancel_request", requestId: "编辑标题" });
  check("哪个文件？");
  emit({ type: "cancel_request", requestId: "q" });
  check("完整命令");
  emit({ type: "cancel_request", requestId: "完整命令" });
  check();
});

test("backup activity is confined to the initial scan and its completion time survives the final snapshot", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "permission", kind: "execute", title: "执行检查" }]],
  });
  const events: EngineEvent[] = [];
  const off = f.engine.subscribe((event) => events.push(event));
  await f.trust();
  await f.create();
  const pending = await f.wait("awaiting_approval");
  const tasks = await f.send({ type: "tasks" });
  assert.ok(tasks.type === "tasks");
  assert.equal(tasks.tasks[0]?.pendingUnclear, "command");
  assert.equal(tasks.tasks[0]?.pending, "执行检查");
  assert.equal(tasks.tasks[0]?.backingUp, undefined);
  const turn = pending.turns[0];
  assert.ok(turn?.before && turn.backedUpAt && turn.backedUpAt >= turn.startedAt);
  const approval = pending.entries.find((e) => e.kind === "approval");
  assert.ok(approval && turn.backedUpAt <= approval.at);
  await f.send({
    type: "approve",
    taskId: "t",
    commandId: "yes",
    requestId: approval.approval.requestId,
    optionId: "allow:1",
  });
  const done = await f.wait("completed");
  off();
  assert.equal(done.task.pendingUnclear, undefined);
  assert.equal(done.task.backingUp, undefined);
  assert.equal(done.turns[0]?.backedUpAt, turn.backedUpAt);
  let busy = false,
    started = false,
    saved = false,
    after = false;
  for (const event of events) {
    if (event.type === "task") {
      busy = event.task.backingUp === true;
      if (busy) {
        assert.equal(saved, false);
        assert.equal(event.task.state, "running");
        started = true;
      }
    }
    if (event.type === "snapshot_progress") {
      assert.equal(busy, event.progress.phase === "before");
      if (event.progress.phase === "after") after = true;
    }
    if (event.type === "turn" && event.turn.before) {
      assert.equal(event.turn.backedUpAt, turn.backedUpAt);
      assert.equal(busy, false);
      saved = true;
    }
  }
  assert.ok(started && saved && after);
  await f.reopen();
  assert.equal((await f.conversation()).turns[0]?.backedUpAt, turn.backedUpAt);
});

test("a failed initial snapshot clears backup activity without inventing a timestamp", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  t.mock.method(Snapshots.prototype, "take", async () => {
    throw new Error("disk full");
  });
  await f.create();
  const failed = await f.wait("failed");
  assert.equal(failed.task.backingUp, undefined);
  assert.equal(failed.turns[0]?.backedUpAt, undefined);
  assert.equal(failed.turns[0]?.before, undefined);
  const history = await f.send({ type: "events", after: 0 });
  assert.ok(
    history.type === "events" && history.events.some((e) => e.type === "task" && e.task.backingUp),
  );
});
