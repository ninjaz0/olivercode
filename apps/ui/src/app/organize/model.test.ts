/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, Organizer, Task } from "@olivercode/contracts";
import { draftFor } from "../../composer/draft.ts";
import { createMockClient } from "../../mock/client.ts";
import { MockEngine } from "../../mock/engine.ts";
import { itemKey, taskList } from "../list.ts";
import { apply, query } from "../workflows.ts";
import { defaults, latestReminder, nextOrder, scope } from "./model.ts";
import { inheritReminder, moveWithUndo, previousPositions } from "./move.ts";

const sidebar = AppSettings.parse({}).sidebar;
const make = (id: string, patch: Partial<Task> = {}) =>
  Task.parse({
    taskId: id,
    projectDir: "D:/project",
    workDir: "D:/project",
    agentId: "test",
    state: "completed",
    title: id,
    updatedAt: 1,
    createdAt: 1,
    turnId: "turn",
    quota: { kind: "unknown" },
    groupId: "g",
    ...patch,
  });
const lists = (list: Task[]) => ({
  tasks: new Map(list.map((t) => [t.taskId, t])),
  projects: new Map(),
  groups: new Map([["g", { name: "组", groupId: "g", createdAt: 1 }]]),
});
test("收起分组留住当前项，计入待审批和方案，稍后和收好分区各自成组", () => {
  const data = lists([
    make("a"),
    make("b", { state: "awaiting_approval" }),
    make("c", { planReady: "x" }),
    make("d", { box: "snoozed" }),
    make("e", { box: "settled" }),
  ]);
  const rows = taskList(
    data,
    { ...sidebar, group: "group" },
    false,
    new Set(["snoozed", "settled"]),
    { current: "a", prefs: { ...defaults, collapsed: ["group-g"] } },
  );
  assert.deepEqual(rows.map(itemKey), [
    "group-g",
    "task-a",
    "other",
    "snoozed",
    "snoozed-group-g",
    "task-d",
    "settled",
    "settled-group-g",
    "task-e",
  ]);
  assert.equal(rows[0] && "urgent" in rows[0] && rows[0].urgent, 2);
  assert.equal(
    taskList(
      lists([make("e", { box: "settled" })]),
      { ...sidebar, group: "group" },
      false,
      new Set(),
    ).some((r) => itemKey(r) === "group-g"),
    false,
  );
});
test("项目按真实仓库根聚合，单项目可拆分，同名异盘不合并，手动次序独立于活动时间", () => {
  const data = lists([
    make("a", { projectDir: "D:/p/a" }),
    make("b", { projectDir: "D:/p/b" }),
    make("c", { projectDir: "E:/p" }),
  ]);
  const roots = new Map([
    ["d:\\p\\a", "D:/p"],
    ["d:\\p\\b", "D:/p"],
  ]);
  const prefs = Organizer.parse({ grouping: "repository", order: ["e:\\p", "d:\\p"] });
  const keys = () =>
    taskList(data, { ...sidebar, group: "folder" }, true, new Set(), { roots, prefs }).map(itemKey);
  assert.deepEqual(keys(), ["folder-e:\\p", "task-c", "folder-d:\\p", "task-a", "task-b"]);
  const visible = taskList(
    data,
    { ...sidebar, group: "folder", hiddenFolders: ["D:/p/b"] },
    true,
    new Set(),
    { roots, prefs },
  );
  const combined = visible.find((r) => itemKey(r) === "folder-d:\\p");
  assert.deepEqual(combined && "paths" in combined && combined.paths, ["D:/p/a"]);
  prefs.badges["folder-d:\\p\\b"] = { grouping: "folder" };
  assert.ok(keys().includes("folder-d:\\p\\b"));
  assert.deepEqual(nextOrder(["a", "b", "c"], "a", "b", true), ["b", "a", "c"]);
  assert.deepEqual(nextOrder(["a", "b"], "gone", "a", true), ["a", "b"]);
});
test("入组只继承全组仍有效的最晚提醒", () => {
  const one = make("a", { box: "snoozed", wakeAt: Date.now() + 10000 });
  const two = make("b", { box: "snoozed", wakeAt: Date.now() + 20000 });
  assert.equal(latestReminder([one, two], "g", []), two.wakeAt);
  assert.equal(latestReminder([one, two, make("x")], "g", []), undefined);
  assert.equal(latestReminder([make("x", { box: "snoozed", wakeAt: 1 })], "g", []), undefined);
});
test("同组新建多项共用旧成员中最晚的提醒，不改其他任务", async () => {
  const engine = new MockEngine("group", false, true);
  const tasks = async () => (await query(engine, { type: "tasks" })).tasks;
  const original = (await tasks()).filter((t) => t.groupId === "month" && t.box !== "archived");
  assert.ok(original.length);
  const then = Date.now() + 60_000;
  for (const [index, t] of original.entries()) {
    await apply(engine, {
      type: "set_box",
      taskId: t.taskId,
      box: "snoozed",
      wakeAt: then + index,
    });
  }
  const added = ["form", "done"];
  await apply(engine, { type: "move_tasks", taskIds: added, groupId: "month" });
  await inheritReminder(engine, "month", added);
  const next = await tasks();
  for (const id of added)
    assert.equal(next.find((t) => t.taskId === id)?.wakeAt, then + original.length - 1);
  assert.equal(next.find((t) => t.taskId === "menu")?.box, "active");
});
test("组草稿按组分开保存，重新加载不覆盖普通草稿", async () => {
  const client = createMockClient();
  for (const id of ["a", "b", undefined]) {
    const draft = draftFor(client, undefined, false, id);
    await draft.ready;
    draft.insert(id ?? "普通");
    assert.ok(await draft.flush());
  }
  const reloaded = { ...client };
  for (const id of ["a", "b", undefined]) {
    const draft = draftFor(reloaded, undefined, false, id);
    await draft.ready;
    assert.equal(draft.get().text, id ?? "普通");
  }
});
test("筛选按完整项目路径和当前搜索词生效，排序可选创建时间和活动时间", () => {
  const a = make("a", { title: "First", unread: true, createdAt: 20 }),
    b = make("b", { updatedAt: 10 });
  assert.equal(scope(sidebar, { search: "firs", unread: true })(a), true);
  assert.equal(
    scope({ ...sidebar, hiddenFolders: ["d:\\PROJECT"] }, { search: "firs", unread: true })(a),
    false,
  );
  const keys = (sort: Organizer["sort"]) =>
    taskList(lists([a, b]), sidebar, false, new Set(), { prefs: { ...defaults, sort } }).map(
      itemKey,
    );
  assert.deepEqual(keys("created"), ["completed", "task-a", "task-b"]);
  assert.deepEqual(keys("recent"), ["completed", "task-b", "task-a"]);
});
test("非连续选区以未移动的邻居为锚点，半批失败恢复成功项", async () => {
  const engine = new MockEngine("group", false, true);
  const state = async () => ({
    projects: new Map(),
    tasks: new Map((await query(engine, { type: "tasks" })).tasks.map((t) => [t.taskId, t])),
    groups: new Map((await query(engine, { type: "groups" })).groups.map((g) => [g.groupId, g])),
  });
  const before = await state();
  const keys = async () =>
    taskList(await state(), { ...sidebar, group: "group" }, false, new Set()).map(itemKey);
  const original = await keys();
  assert.equal(previousPositions(before.tasks.values(), new Set(["form", "done"])).length, 2);
  const r = await moveWithUndo(engine, before, {
    type: "move_tasks",
    taskIds: ["form", "gone", "done"],
    groupId: "month",
  });
  assert.ok(r.undo);
  assert.notDeepEqual(await keys(), original);
  await r.undo();
  assert.deepEqual(await keys(), original);
  const g = await moveWithUndo(engine, await state(), {
    type: "move_group",
    groupId: "cafe",
    anchor: { id: "month", side: "after" },
  });
  assert.ok(g.undo);
  await g.undo();
  assert.deepEqual(await keys(), original);
  const changed = await moveWithUndo(engine, await state(), {
    type: "move_tasks",
    taskIds: ["menu"],
    groupId: "month",
  });
  await apply(engine, { type: "move_tasks", taskIds: ["menu"], groupId: null });
  assert.ok(changed.undo);
  await assert.rejects(changed.undo, /changed/);
});

import { applyView, snapshot, suggestion } from "./views.ts";

test("保存视图只带筛选和顺序，不覆盖任务卡、图标和窗口", () => {
  const settings = AppSettings.parse({
    organizer: { sort: "created", grouping: "repository" },
    sidebar: { hiddenFolders: ["A"], group: "folder" },
  });
  const saved = snapshot(settings, { search: "文档", unread: true }, "  本周  ", "v");
  assert.equal(saved.name, "本周");
  const next = AppSettings.parse({
    organizer: { cards: ["changes"], width: 400 },
    sidebar: { rightOpen: false },
  });
  const patch = applyView(next, saved);
  assert.deepEqual(patch.sidebar?.hiddenFolders, ["A"]);
  assert.equal(patch.sidebar?.rightOpen, false);
  assert.equal(patch.organizer?.sort, "created");
  assert.deepEqual(patch.organizer?.cards, ["changes"]);
  assert.equal(patch.organizer?.width, 400);
  assert.deepEqual(suggestion('{"sidebarRow":["title","time"]}'), ["title", "time"]);
  for (const value of ['["time"]', '["title","title"]', '["title","extra"]', "[abc]"])
    assert.equal(suggestion(`{"sidebarRow":${value}}`), undefined);
});

test("项目显示名字只改标题，原路径保留", () => {
  const data = lists([make("a")]);
  data.projects.set("D:/project", {
    projectDir: "D:/project",
    displayName: "我的项目",
    pinned: false,
  });
  const rows = taskList(data, { ...sidebar, group: "folder" }, false, new Set());
  assert.ok(rows.some((r) => "path" in r && r.path === "D:/project" && r.title === "我的项目"));
});
