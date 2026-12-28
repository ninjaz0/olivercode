/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { EngineEvent, type Query, Response } from "@olivercode/contracts";
import { type Action, issue } from "../../composer/model.ts";
import { MockEngine } from "../../mock/engine.ts";

function demo(scene = "plan", failure?: string) {
  const engine = new MockEngine(scene, false, true, { failure });
  const events: EngineEvent[] = [];
  engine.subscribe((e) => events.push(EngineEvent.parse(e)));
  const ask = async <T extends Query>(q: T) => {
    const r = Response.parse(await engine.request(q));
    if (r.type !== q.type) throw new Error("wrong_response");
    return r as Extract<Response, { type: T["type"] }>;
  };
  return {
    ask,
    events,
    run: (a: Action, id?: string) => issue(engine, a, id),
    read: (taskId: string) => ask({ type: "conversation", taskId }),
  };
}
const projectDir = "D:\\咖啡店网站";
const create = {
  type: "create",
  taskId: "new",
  text: "检查",
  agentId: "codex",
  projectDir,
  copy: {},
} as const;
test("先给方案只读，先写记录再等人，接受命令只生效一次，下一轮恢复动手", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { run, events, read } = demo("done", "write");
  await assert.rejects(run({ ...create, agentId: "anti", mode: "plan" }), /unsupported/);
  await run({ ...create, mode: "plan" });
  for (let i = 0; i < 8; i++) ctx.mock.timers.tick(1000);
  const c = await read("new");
  assert.equal(c.turns[0]?.mode, "plan");
  assert.equal(c.task.summary?.files, 0);
  assert.ok(
    c.entries.some(
      (e) => e.kind === "approval" && e.approval.automatic && e.approval.selected === "no",
    ),
  );
  const entryId = c.task.planReady;
  assert.ok(entryId);
  const ready = events.findIndex((e) => e.type === "task" && e.task.planReady === entryId);
  assert.ok(
    ready > 0 &&
      events.slice(0, ready).some((e) => e.type === "entry" && e.entry.entryId === entryId),
  );
  const accept = { type: "accept_plan", entryId, taskId: "new" } as const;
  const receipt = await run(accept, "accept");
  assert.deepEqual(await run(accept, "accept"), receipt);
  await assert.rejects(run(accept), /stale_plan/);
  const after = await read("new");
  assert.equal(after.task.planReady, undefined);
  assert.equal(after.turns.length, 2);
  assert.equal(after.turns[1]?.mode, "do");
  assert.equal(after.task.workDir, c.task.workDir);
});
test("另开任务执行和取消方案均保留原方案正文，停止规划不交付", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { read, run } = demo();
  const taskId = "plan",
    entryId = "budget";
  const before = await read(taskId);
  assert.equal(
    (await run({ type: "accept_plan", taskId, entryId, newTaskId: "other" })).taskId,
    "other",
  );
  assert.deepEqual((await read(taskId)).entries, before.entries);
  assert.equal((await read("other")).task.forkedFrom, taskId);
  assert.equal((await read("other")).task.workDir, before.task.workDir);
  assert.deepEqual((await read("other")).task.workspace, before.task.workspace);
  assert.equal((await read(taskId)).task.planReady, undefined);
  await run({ type: "send", taskId, text: "再看看", mode: "plan" });
  ctx.mock.timers.tick(5);
  await run({ type: "stop", taskId });
  assert.equal((await read(taskId)).task.planReady, undefined);
  const second = demo();
  await second.run({ type: "dismiss_plan", taskId, entryId });
  assert.equal((await second.read(taskId)).task.planReady, undefined);
  await assert.rejects(second.run({ type: "accept_plan", taskId, entryId }), /stale_plan/);
});
test("旁边问单独限额，无快照、不进搜索、不打断原任务，删除时一起清掉", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { read, run, events, ask } = demo();
  const request = {
    type: "ask_side",
    taskId: "form",
    text: "旁边的小问题",
    newTaskId: "s",
    quote: "原文",
  } as const;
  const before = await read("form");
  await assert.rejects(run({ ...request, taskId: "book" }), /unsupported/);
  await run(request);
  await run({ ...request, newTaskId: "s2" });
  await run({ ...request, newTaskId: "s3" });
  ctx.mock.timers.tick(1);
  assert.equal((await read("s")).task.state, "running");
  assert.equal((await read("s2")).task.state, "running");
  assert.equal((await read("s3")).task.state, "queued");
  ctx.mock.timers.tick(1000);
  assert.equal((await read("s3")).task.state, "running");
  assert.deepEqual(await read("form"), before);
  const c = await read("s");
  assert.equal(c.task.sideOf, "form");
  assert.equal(c.task.unread, false);
  assert.ok(c.entries.some((e) => e.kind === "message" && e.text.includes("原文")));
  assert.ok(!events.some((e) => e.type === "snapshot_progress"));
  assert.equal((await ask({ type: "search", text: "小问题" })).hits.length, 0);
  await run({ type: "send", taskId: "s", text: "再问一句" });
  await run({ type: "stop", taskId: "form" });
  await run({ type: "delete", taskId: "form" });
  await assert.rejects(read("s"), /not_found/);
});
test("另开一份只保留指定位置之前的对话，等发话才跑，不继承附件和撤回", async () => {
  const { read, run, ask } = demo();
  const original = await read("done");
  const source = original.entries[0];
  assert.ok(source);
  await run({ type: "branch", taskId: "done", entryId: source.entryId, newTaskId: "b", copy: {} });
  const result = await read("b");
  assert.equal(result.task.forkedFrom, "done");
  assert.equal(result.entries.length, 1);
  assert.ok(result.entries[0]?.kind === "message" && !result.entries[0].attachments);
  assert.deepEqual(result.turns, []);
  assert.deepEqual((await ask({ type: "task_changes", taskId: "b" })).changes, []);
  assert.deepEqual(await read("done"), original);
});
test("目标先停再继续，卡住和上限后可以再开，安静结束不标未读", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  for (const failure of ["stuck", "limit", undefined]) {
    const { read, run } = demo("done", failure);
    const taskId = "new";
    await run({
      ...create,
      report: "if_needed",
      goal: { text: "没有错字", maxRounds: failure === "limit" ? 1 : 10 },
    });
    await run({ type: "pause_goal", taskId, paused: true });
    for (let i = 0; i < 10; i++) ctx.mock.timers.tick(1000);
    const initial = await read(taskId);
    assert.equal(initial.task.nothingToReport, true);
    assert.equal(initial.task.unread, false);
    assert.equal(initial.turns.length, 1);
    await run({ type: "pause_goal", taskId, paused: false });
    for (let i = 0; i < 20; i++) ctx.mock.timers.tick(1000);
    const final = await read(taskId);
    assert.equal(final.task.goal?.state, failure ?? "met");
    assert.equal(final.turns.at(-1)?.goalRound, failure === "stuck" ? 2 : 1);
    assert.ok(final.turns.every((t) => !!t.before && !!t.after));
    if (failure) await run({ type: "pause_goal", taskId, paused: false });
    await run({ type: "set_goal", taskId, goal: null });
    assert.equal((await read(taskId)).task.goal, undefined);
  }
});
test("批量副本并行，放回前处理占用与冲突，有未保存改动不能直接删除", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { read, run, ask } = demo("empty", "conflict");
  const dir = "D:\\git";
  await run({ type: "trust", projectDir: dir });
  const taskId = "new";
  const next = { ...create, projectDir: dir, batchId: "pair", copy: { base: "dev" } };
  assert.ok((await ask({ type: "copy_options", projectDir: dir })).branches.includes("dev"));
  await run(next);
  await run({ ...next, taskId: "second" });
  assert.notEqual((await read(taskId)).task.workDir, (await read("second")).task.workDir);
  for (let i = 0; i < 12; i++) ctx.mock.timers.tick(1000);
  assert.equal((await ask({ type: "copies" })).copies.filter((c) => c.unsaved).length, 2);
  await assert.rejects(run({ type: "remove_copy", taskId }), /unsaved_copy/);
  await run({ ...next, copy: undefined, taskId: "original" });
  ctx.mock.timers.tick(1);
  await assert.rejects(run({ type: "put_back", taskId }), /project_busy/);
  await run({ type: "stop", taskId: "original" });
  const conflict = await run({ type: "put_back", taskId });
  assert.equal(conflict.status, "conflict");
  await run({ type: "put_back", taskId, overwrite: conflict.conflicts });
  assert.ok((await ask({ type: "put_back_preview", taskId })).files[0]?.same);
  await run({ type: "undo_put_back", taskId });
  assert.ok(!(await ask({ type: "put_back_preview", taskId })).files[0]?.same);
  await run({ type: "remove_copy", taskId, force: true });
  await assert.rejects(run({ type: "send", taskId, text: "继续" }), /copy_removed/);
});
test("副本不可用时拒绝另开任务，复制未完成时不能在旁边问", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const full = demo("plan", "no_space");
  await assert.rejects(
    full.run({ type: "branch", taskId: "plan", newTaskId: "failed", copy: {} }),
    /no_space/,
  );
  await assert.rejects(full.read("failed"), /not_found/);
  const { run, read } = demo();
  await run(create);
  const side = { type: "ask_side", taskId: "new", newTaskId: "side", text: "怎么样" } as const;
  await assert.rejects(run(side), /task_busy/);
  for (let i = 0; i < 2; i++) ctx.mock.timers.tick(1000);
  await run(side);
  assert.deepEqual((await read("side")).task.workspace, (await read("new")).task.workspace);
  await assert.rejects(run({ ...side, taskId: "side", newTaskId: "nested" }), /unsupported/);
});

test("放回前读清单不写文件，保留冲突的文件，退回只处理选中的文件", async () => {
  const { ask, run, events } = demo("cpback");
  const taskId = "done";
  const preview = () => ask({ type: "put_back_preview", taskId });
  const before = await preview();
  assert.deepEqual(
    before.files.filter((f) => f.conflict).map((f) => f.change.path),
    ["样式/样式.css"],
  );
  assert.equal(events.length, 0);
  const paths = before.files.filter((f) => !f.conflict).map((f) => f.change.path);
  const request = { type: "put_back", taskId, paths } as const;
  const receipt = await run(request, "pick");
  const total = events.length;
  assert.deepEqual(await run(request, "pick"), receipt);
  assert.equal(events.length, total);
  assert.deepEqual(
    (await preview()).files.filter((f) => f.same).map((f) => f.change.path),
    paths,
  );
  assert.equal(
    (await ask({ type: "copies" })).copies.find((c) => c.taskId === taskId)?.unsaved,
    true,
  );
  await run({ type: "undo_put_back", taskId });
  assert.deepEqual(await preview(), before);
});
test("预览后新冲突和退回冲突只在明确同意覆盖后生效", async () => {
  for (const [scene, failure, type] of [
    ["batch", "late_conflict", "put_back"],
    ["cpok", "undo_conflict", "undo_put_back"],
  ] as const) {
    const { read, run } = demo(scene, failure);
    const taskId = scene === "batch" ? "winter-a" : "done";
    const before = await read(taskId);
    const r = await run({ type, taskId });
    assert.ok(r.status === "conflict" && r.conflicts?.length);
    assert.deepEqual(await read(taskId), before);
    assert.equal((await run({ type, taskId, overwrite: r.conflicts })).status, "done");
    assert.notDeepEqual((await read(taskId)).task.workspace, before.task.workspace);
  }
});
test("模拟清理只移除干净的副本，保留任务和没放回的改动", async () => {
  const { run, read, ask } = demo("s_wt");
  await assert.rejects(run({ type: "remove_copy", taskId: "done" }), /unsaved_copy/);
  await run({ type: "remove_copy", taskId: "clean" });
  const { workspace } = (await read("clean")).task;
  assert.ok(workspace.kind === "copy" && workspace.state === "removed");
  assert.equal(
    (await ask({ type: "copies" })).copies.some((c) => c.taskId === "clean"),
    false,
  );
});
