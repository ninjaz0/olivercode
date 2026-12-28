import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings } from "@olivercode/contracts";
import {
  activate,
  close,
  destination,
  duplicate,
  follow,
  fullPath,
  initial,
  keep,
  select,
  step,
  type Tabs,
} from "./model.ts";

const tasks = new Map(
  ["a", "b", "c", "d"].map((taskId) => [
    taskId,
    { taskId, projectDir: "D:\\项目", workDir: "D:\\工作副本" },
  ]),
);
const open = (state: Tabs, taskId: string, path?: string) =>
  follow(state, { page: "task", taskId, panel: path ? "files" : undefined, path }, tasks);
const four = () => [...tasks.keys()].reduce((s, id) => open(s, id), initial);

test("默认不开标签。每个任务记录项目，预览只替换临时文件，留下或改名的继续保留", () => {
  assert.equal(AppSettings.parse({}).showTabs, false);
  let s = open(open(initial, "a"), "a", "图/1.png");
  assert.equal(s.items[0]?.projectDir, "D:\\项目");
  assert.equal(s.items.length, 2);
  s = open(s, "b", "图/2.png");
  const file = s.items[1];
  assert.ok(file?.temporary);
  assert.equal(fullPath(file), "D:\\工作副本\\图\\2.png");
  s = keep(s, file, "工作图");
  s = open(s, "a", "图/1.png");
  assert.equal(s.items.length, 3);
  assert.equal(s.items[1]?.name, "工作图");
  assert.ok(!s.items[1]?.temporary);
  assert.equal(s.items[2]?.path, "图/1.png");
  assert.equal(fullPath({ ...file, workDir: "/work/" }), "/work/图/2.png");
});
test("复制视图只改变标签号，切换、改名、关闭互不影响", () => {
  const s = open(initial, "a");
  const original = s.items[0];
  assert.ok(original);
  const duplicated = duplicate(s, original);
  const copy = duplicated.items[1];
  assert.ok(copy);
  assert.notEqual(copy.id, original.id);
  assert.deepEqual(destination(copy), destination(original));
  const renamed = keep(duplicated, copy, "新标签");
  assert.equal(follow(renamed, destination(copy), tasks).active, copy.id);
  assert.equal(renamed.items[0]?.name, undefined);
  assert.equal(step(renamed, false)?.id, original.id);
  assert.equal(step(activate(s), true)?.id, original.id);
  assert.equal(close(renamed, copy.id, "one").active, original.id);
});
test("连选、加选、关选中、其他、右边和全部，优先停在右边能用的标签", () => {
  const s = activate(four(), 1);
  const range = select(s, 3, true);
  assert.deepEqual(range.selected, [1, 2, 3]);
  const partial = select(range, 2, false);
  assert.deepEqual(partial.selected, [1, 3]);
  const closed = close(partial, 3, "selected");
  assert.equal(closed.active, 2);
  assert.deepEqual(
    closed.items.map((t) => t.id),
    [2, 4],
  );
  assert.equal(close(s, 2, "others").active, 2);
  assert.deepEqual(
    close(s, 2, "right").items.map((t) => t.id),
    [1, 2],
  );
  assert.equal(close(s, 3, "all").active, undefined);
  assert.equal(step(initial, true), undefined);
  assert.deepEqual(destination(), { page: "new" });
});
test("同名文件属于不同任务，任务删除或换了工作目录就清掉旧视图", () => {
  let s = open(initial, "a", "说明.txt");
  const tab = s.items[0];
  assert.ok(tab);
  s = open(keep(s, tab), "b", "说明.txt");
  const updated = new Map(tasks);
  updated.delete("a");
  updated.set("b", { taskId: "b", projectDir: "/new", workDir: "/new" });
  assert.deepEqual(follow(s, { page: "new" }, updated).items, []);
});

import { dropPeer, splitRoute } from "./companion.ts";
import { reopen } from "./model.ts";

test("并排任务的右侧标签沿用任务路由，重开时跳过已移动或删除的目录", () => {
  const route = splitRoute(splitRoute({ page: "task", taskId: "a" }, "b"), "c");
  const left = dropPeer(route, "c");
  assert.equal(left.beside, "b");
  const state = follow(four(), left, tasks);
  assert.deepEqual(destination(state.items[0]), left);
  const removed = close(close(state, 1, "one"), 2, "one");
  const current = new Map(tasks);
  current.delete("b");
  const next = reopen(removed, current);
  assert.ok(next);
  assert.deepEqual(destination(next.items.at(-1)), left);
  assert.equal(reopen(next, current), undefined);
});
