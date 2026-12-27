/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Entry, Turn } from "@olivercode/contracts";
import {
  atBottom,
  liveChanges,
  locate,
  type Message,
  projectPath,
  safeUrl,
  searchRows,
  timeline,
} from "./timeline.ts";

const base = { turnId: "t", taskId: "q", at: 10 };
const text = (n: number, value: string): Message => ({
  ...base,
  entryId: String(n),
  kind: "message",
  text: value,
  role: "assistant",
  messageId: "part",
});
const call = (entryId: string, status = "completed") =>
  Entry.parse({
    ...base,
    entryId,
    kind: "tool",
    title: "写",
    toolKind: "edit",
    toolCallId: entryId,
    status,
    paths: ["目录/名.txt"],
    diffs: [{ path: "目录/名.txt", oldText: "a\r\nb\r\n", newText: "a\r\nc\r\n" }],
  });
test("同一段流式文字可跨片段查找，不串消息、角色、轮次，结束条只出现一次", () => {
  const entries: Entry[] = [
    text(1, "北"),
    text(2, "京 北京"),
    { ...text(3, "三"), messageId: "another" },
    { ...text(4, "四"), role: "user" },
    { ...text(5, "五"), turnId: "t2" },
  ];
  const turns = [
    Turn.parse({
      ...base,
      state: "completed",
      startedAt: 1,
      endedAt: 10,
      undone: false,
      skipped: [],
    }),
  ];
  const rows = timeline(entries, turns, "all");
  assert.deepEqual(
    rows.map((r) => r.text),
    ["北京 北京", "三", "四", "", "五"],
  );
  assert.equal(locate(rows, entries, "2"), 0);
  assert.deepEqual(searchRows(rows, "北京"), [
    { row: 0, occurrence: 0 },
    { row: 0, occurrence: 1 },
  ]);
  assert.equal(entries[0]?.kind === "message" && entries[0].text, "北");
});
test("四档工具展示、进行中的改动统计和折叠里的定位", () => {
  const entries: Entry[] = [call("a"), call("b", "failed"), call("c", "in_progress")];
  const all = timeline(entries, [], "all");
  assert.deepEqual(
    all.map((r) => r.kind),
    ["tools", "writing"],
  );
  const folded = timeline(entries, [], "folded");
  assert.ok(folded[0]?.kind === "tools" && folded[0].folded);
  assert.equal(locate(folded, entries, "b"), 0);
  assert.deepEqual(
    timeline(entries, [], "failed").map((r) => r.key),
    ["b"],
  );
  assert.equal(timeline(entries, [], "result").length, 0);
  assert.deepEqual(liveChanges(entries, "t"), [
    { path: "目录/名.txt", kind: "modified", binary: false, additions: 1, deletions: 1 },
  ]);
});
test("一万条消息只按字面查找，区分滚动取整和主动上翻", () => {
  const entries = Array.from({ length: 10000 }, (_, i) => ({
    ...text(i, `第${i}条 .[A]`),
    messageId: String(i),
  }));
  const rows = timeline(entries, [], "all");
  assert.deepEqual(searchRows(rows, "第9999条 .[a]"), [{ row: 9999, occurrence: 0 }]);
  assert.equal(searchRows(rows, "").length, 0);
  assert.equal(atBottom({ scrollHeight: 3200, scrollTop: 2599.75, clientHeight: 600 }), true);
  assert.equal(atBottom({ scrollHeight: 3200, scrollTop: 2589, clientHeight: 600 }), false);
});
test("Markdown 仅允许明确的网页链接，拒绝本地文件、脚本、凭据、控制符和相对路径", () => {
  assert.equal(safeUrl("HTTPS://example.com/页"), "https://example.com/%E9%A1%B5");
  for (const v of [
    "//example.com",
    "file:///a",
    "C:\\test",
    "./index.html",
    "javascript:alert(1)",
    "data:image/png;base64,A",
    "https://a@b",
    "https://a/\n",
    "https://a/\u202e",
  ])
    assert.equal(safeUrl(v), undefined);
});
test("任务里的路径兼容 Windows 盘符和 UNC，不把同名前缀与上级目录交给文件页", () => {
  assert.equal(projectPath("D:\\项目", "d:/项目/脚本/一.js"), "脚本/一.js");
  assert.equal(projectPath("\\\\共享\\资料", "\\\\共享\\资料\\图.jpg"), "图.jpg");
  assert.equal(projectPath("/dir", "/dir/a"), "a");
  for (const s of ["D:\\项目二\\a", "C:/a", "..\\a", "a/../../b", "/elsewhere"])
    assert.equal(projectPath("D:\\项目", s), undefined);
});
