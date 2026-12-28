/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, type EngineEvent, type Task } from "@olivercode/contracts";
import { maySuggest, recalled } from "../composer/history.ts";
import { MockEngine } from "../mock/engine.ts";
import { defaults, resolveBindings } from "../shortcuts/bindings.ts";
import { formatShortcuts } from "../shortcuts/table.ts";
import { itemKey, taskList } from "./list.ts";
import { drop, nudge, selectionFor } from "./ordering.ts";
import { apply, query } from "./workflows.ts";

async function overview(engine: MockEngine) {
  const { tasks } = await query(engine, { type: "tasks" });
  const { groups } = await query(engine, { type: "groups" });
  const map = new Map(tasks.map((t) => [t.taskId, t]));
  const rows = taskList(
    { tasks: map, groups: new Map(groups.map((g) => [g.groupId, g])), projects: new Map() },
    { ...AppSettings.parse({}).sidebar, group: "group" },
    false,
    new Set(),
  );
  return { rows, map };
}

test("收好前预览不改任务，确认时跳过已排除的项目，手动移出的任务不跟着整批撤回", async () => {
  const prefs = AppSettings.parse({});
  const engine = new MockEngine("s_threads", false, true, { preferences: () => prefs });
  const { previewId, candidates } = await query(engine, { type: "settlement_preview", days: 30 });
  assert.equal(candidates.length, 2);
  const first = candidates[0]?.taskId,
    second = candidates[1]?.taskId;
  assert.ok(first && second);
  assert.equal((await overview(engine)).map.get(first)?.box, "active");
  await apply(engine, { type: "set_auto_settle", taskId: second, enabled: false });
  prefs.autoSettleDays = 30;
  const changed = await apply(engine, { type: "confirm_settlement", previewId });
  assert.deepEqual(changed.affected, [first]);
  await assert.rejects(apply(engine, { type: "confirm_settlement", previewId }), /stale_preview/);
  const batches = await query(engine, { type: "settlement_batches" });
  assert.equal(batches.confirmedDays, 30);
  const batchId = batches.batches[0]?.batchId;
  assert.ok(batchId);
  await apply(engine, { type: "set_box", taskId: first, box: "archived" });
  assert.deepEqual((await apply(engine, { type: "undo_settlement", batchId })).affected, []);
  assert.equal((await overview(engine)).map.get(first)?.box, "archived");
});

test("预览同意后整批撤回只做一次，回执事件在任务更新之后", async () => {
  const prefs = AppSettings.parse({ autoSettleDays: 30 });
  const engine = new MockEngine("s_threads", false, true, { preferences: () => prefs });
  const { previewId } = await query(engine, { type: "settlement_preview", days: 30 });
  const { settlementId } = await apply(engine, { type: "confirm_settlement", previewId });
  assert.ok(settlementId);
  const events: EngineEvent[] = [];
  engine.subscribe((e) => events.push(e));
  const cmd = { type: "undo_settlement", batchId: settlementId, commandId: "undo-one" } as const;
  const done = await engine.request(cmd);
  assert.equal(done.type, "receipt");
  assert.equal(done.affected?.length, 2);
  assert.deepEqual(await engine.request(cmd), done);
  assert.deepEqual(
    events.map((e) => e.type),
    ["task", "task", "receipt"],
  );
});

test("按屏幕次序移动多选，键盘与拖动用同一个邻居，不能以自己为锚点；保留更新时间", async () => {
  const engine = new MockEngine("group", false, true);
  const { rows, map } = await overview(engine);
  const block = selectionFor(rows, new Set(["menu", "form"]), { taskId: "form", groupId: "cafe" });
  assert.equal(block?.type, "move_tasks");
  assert.deepEqual(block.taskIds, ["form", "menu"]);
  assert.equal(drop(block, { taskId: "menu", groupId: "cafe" }, "after"), undefined);
  const next = nudge(rows, block, "after");
  assert.ok(next);
  assert.deepEqual(next, drop(block, { taskId: "done", groupId: "cafe" }, "after"));
  await apply(engine, next);
  const updated = await overview(engine);
  assert.deepEqual(updated.rows.map(itemKey).slice(0, 4), [
    "group-cafe",
    "task-done",
    "task-form",
    "task-menu",
  ]);
  assert.equal(updated.map.get("menu")?.updatedAt, map.get("menu")?.updatedAt);
  const across = nudge(updated.rows, block, "after");
  assert.deepEqual(across, {
    type: "move_tasks",
    groupId: "month",
    taskIds: ["form", "menu"],
    anchor: { id: "inv", side: "before" },
  });
  const group = nudge(rows, { type: "move_group", groupId: "cafe" }, "after");
  assert.ok(group);
  await apply(engine, group);
  assert.equal((await overview(engine)).rows.map(itemKey)[0], "group-month");
});

test("分组中按手动次序折叠相邻的同批任务，移动时能整批跨过，拆开后保留各自位置", async () => {
  const { map } = await overview(new MockEngine("group", false, true));
  const sample = map.get("done");
  assert.ok(sample);
  const task = (taskId: string, manualOrder: number, batchId?: string): Task => ({
    ...sample,
    taskId,
    batchId,
    groupId: undefined,
    manualOrder,
  });
  const list = (tasks: Task[], open = false) =>
    taskList(
      { tasks: new Map(tasks.map((t) => [t.taskId, t])), projects: new Map(), groups: new Map() },
      { ...AppSettings.parse({}).sidebar, group: "group" },
      false,
      new Set(open ? ["batch-pair"] : []),
    );
  const a = task("a", 1, "pair"),
    b = task("b", 2, "pair");
  const tasks = [b, a, task("before", 0), task("after", 3)];
  const closed = list(tasks);
  assert.deepEqual(closed.map(itemKey), ["other", "task-before", "batch-pair", "task-after"]);
  const move = (id: string) => ({ type: "move_tasks" as const, groupId: null, taskIds: [id] });
  assert.equal(nudge(closed, move("before"), "after")?.anchor?.id, "b");
  assert.equal(nudge(closed, move("after"), "before")?.anchor?.id, "a");
  assert.equal(nudge(list(tasks, true), move("before"), "after")?.anchor?.id, "a");
  assert.deepEqual(list([a, task("middle", 2), { ...b, manualOrder: 3 }]).map(itemKey), [
    "other",
    "task-a",
    "task-middle",
    "task-b",
  ]);
});

test("部分拒绝只标错对应任务，所有邻居过期也保留各条结果", async () => {
  const engine = new MockEngine("group", false, true);
  const base = { type: "move_tasks", taskIds: ["form", "gone", "menu"], groupId: "month" } as const;
  const r = await apply(engine, { ...base, taskIds: [...base.taskIds] });
  assert.deepEqual(r.results, [
    { taskId: "form" },
    { taskId: "gone", error: "not_found" },
    { taskId: "menu" },
  ]);
  const failed = await apply(engine, {
    ...base,
    taskIds: ["form", "menu"],
    anchor: { id: "gone", side: "before" },
  });
  assert.equal(failed.status, "failed");
  assert.deepEqual(
    failed.results?.map((x) => x.error),
    ["stale_anchor", "stale_anchor"],
  );
});

test("预设只发编号，时间由引擎决定；重复和过期提交不改变已排好的提醒", async () => {
  const prefs = AppSettings.parse({
    snoozePresets: [{ presetId: "1", days: 0, time: "12:30", label: "午后" }],
  });
  const engine = new MockEngine("done", false, true, { preferences: () => prefs });
  const time = await query(engine, { type: "snooze_times" });
  const wake = time.times[0]?.wakeAt;
  assert.ok(wake && wake > Date.now());
  const cmd = {
    type: "set_box",
    box: "snoozed",
    presetId: "1",
    taskId: "done",
    commandId: "preset",
  } as const;
  const first = await engine.request(cmd);
  const old = (await overview(engine)).map.get("done");
  assert.equal(old?.wakeAt, wake);
  prefs.snoozePresets = [];
  assert.deepEqual(await engine.request(cmd), first);
  await assert.rejects(engine.request({ ...cmd, commandId: "other" }), /unknown_preset/);
  assert.deepEqual((await overview(engine)).map.get("done"), old);
});

test("换文件夹前核对末轮和信任，成功后只留下能看的对话，不把复制的输入算作新问题", async () => {
  const engine = new MockEngine("done", false, true);
  const { map } = await overview(engine);
  const src = map.get("done"),
    dest = map.get("inv");
  assert.ok(src && dest);
  const cmd = {
    type: "move_task",
    newTaskId: "successor",
    taskId: src.taskId,
    turnId: src.turnId,
    projectDir: dest.projectDir,
  } as const;
  await assert.rejects(apply(engine, { ...cmd, turnId: "old" }), /changed/);
  await assert.rejects(apply(engine, { ...cmd, projectDir: "D:\\Unselected" }), /not_trusted/);
  assert.equal((await overview(engine)).map.get(src.taskId)?.box, "active");
  const r = await apply(engine, cmd);
  assert.equal(r.taskId, cmd.newTaskId);
  const next = await query(engine, { type: "conversation", taskId: cmd.newTaskId });
  assert.equal((await overview(engine)).map.get(src.taskId)?.box, "archived");
  assert.equal(next.task.forkedFrom, src.taskId);
  assert.equal(next.task.permission, "ask");
  assert.ok(next.entries.some((e) => e.kind === "message" && e.role === "user"));
  assert.equal(
    next.entries.some((e) => e.kind === "tool" || (e.kind === "message" && e.attachments?.length)),
    false,
  );
  assert.deepEqual(
    (await query(engine, { type: "prompt_history", taskId: cmd.newTaskId })).items,
    [],
  );
});
test("找回旧问题时不能把另一个项目的相对文件带进来；已缺失的附件一并计数", async () => {
  const e = new MockEngine("done", false, true, { failure: "history" });
  const { items } = await query(e, { type: "prompt_history", taskId: "done" });
  const row = items[0];
  assert.ok(row);
  assert.equal(recalled(row, "done").missing, 1);
  assert.equal(recalled(row, "other").missing, 2);
  assert.deepEqual(recalled(row).files, []);
  const first = await query(e, { type: "prompt_history", limit: 1 });
  assert.ok(first.nextBeforeEntryId);
  const second = await query(e, {
    type: "prompt_history",
    limit: 1,
    beforeEntryId: first.nextBeforeEntryId,
  });
  assert.notEqual(first.items[0]?.entryId, second.items[0]?.entryId);
});

test("建议默认关闭，启用后仅该轮有效，取消后旧返回和新查询都不填", async () => {
  const prefs = AppSettings.parse({});
  const engine = new MockEngine("done", false, true, { preferences: () => prefs, suggest: true });
  const task = (await overview(engine)).map.get("done");
  assert.ok(task);
  const q = {
    type: "suggest_prompt",
    taskId: task.taskId,
    turnId: task.turnId,
    revision: 1,
    empty: true,
  } as const;
  assert.equal((await query(engine, q)).text, undefined);
  prefs.textModels.suggestion = { mode: "cheap" };
  assert.ok((await query(engine, q)).text);
  assert.equal((await query(engine, { ...q, turnId: "old" })).text, undefined);
  await query(engine, { ...q, empty: false, dismiss: true, revision: 2 });
  assert.equal((await query(engine, q)).text, undefined);
  assert.equal((await query(engine, { ...q, revision: 3 })).text, undefined);
  assert.equal(maySuggest({ ...task, endedAt: 1 }, 180001), false);
  for (const patch of [
    { box: "archived" },
    { sideOf: "parent" },
    { scheduleId: "x" },
    { pending: "?" },
    { recording: true },
  ] as Partial<Task>[])
    assert.equal(maySuggest({ ...task, ...patch }), false);
});

test("草稿、建议、排序、文字格式听从改键，格式键不占用侧栏键，中文选字不触发", () => {
  for (const mac of [true, false]) {
    const b = defaults(mac);
    assert.notEqual(b.formatBold, b.sidebar);
    assert.notEqual(b.orderUp, b.prevTurn);
    assert.ok(formatShortcuts.every(([, key]) => b[key]));
    const bindings = resolveBindings(mac, {
      sendKey: "enter",
      shortcuts: { [mac ? "mac" : "win"]: { promptHistory: "Alt+H", acceptSuggestion: null } },
    });
    assert.equal(bindings.valid, true);
    const e = {
      ctrlKey: false,
      altKey: true,
      metaKey: false,
      shiftKey: false,
      code: "KeyH",
      key: "h",
    };
    assert.equal(bindings.match(e, "promptHistory"), true);
    assert.equal(bindings.match({ ...e, isComposing: true }, "promptHistory"), false);
    assert.deepEqual(bindings.keys("acceptSuggestion"), []);
  }
});
