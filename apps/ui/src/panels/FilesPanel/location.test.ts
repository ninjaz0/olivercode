/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { currentRoute, go } from "../../app/route.ts";
import { destination } from "../TerminalPanel/links.ts";
import { columnRange, draftRange, lineIndex, openFileAt } from "./location.ts";

test("终端的文件位置与任务和路径一起导航，普通链接不会沿用上个行列", () => {
  const old = currentRoute();
  try {
    const link = destination("D:\\项目", "D:\\项目\\样例 #1.ts(30000,7)");
    assert.ok(link && "path" in link);
    openFileAt("task-a", link);
    assert.deepEqual(currentRoute(), {
      page: "task",
      panel: "files",
      taskId: "task-a",
      path: "样例 #1.ts",
      filePosition: { line: 30000, column: 7 },
    });
    openFileAt("task-b", { path: "样例 #1.ts" });
    const next = currentRoute();
    assert.ok(next.page === "task" && next.taskId === "task-b" && !next.filePosition);
  } finally {
    go(old);
  }
});

test("行列从一开始，边界和空行可用，查看和编辑都不会拆开表情", () => {
  const text = "首行\n甲🎵乙\n\n末";
  for (const column of [2, 3]) {
    const at = { line: 2, column };
    const { row, start, end } = draftRange(text, at);
    assert.equal(row, lineIndex(4, at));
    assert.equal(text.slice(start, end), "🎵");
    assert.deepEqual(columnRange("甲🎵乙", column), { start: 1, end: 3 });
  }
  assert.deepEqual(draftRange(text, { line: 3, column: 6 }), { row: 2, start: 8, end: 8 });
  assert.deepEqual(draftRange(text, { line: 100000, column: 2000 }), { row: 3, start: 9, end: 10 });
  assert.deepEqual(columnRange("", 1), { start: 0, end: 0 });
  assert.equal(lineIndex(1, { line: -1, column: 0 }), 0);
});
