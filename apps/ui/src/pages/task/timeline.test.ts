/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Entry, Turn } from "@olivercode/contracts";
import { responseLabel, stepLabel } from "./label.ts";
import { displayPath, pathKey, relativeLabel } from "./path.ts";
import {
  atBottom,
  displayEntries,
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
  assert.equal(locate(folded, entries, "b"), 1);
  assert.deepEqual(
    timeline(entries, [], "failed").map((r) => r.key),
    ["b"],
  );
  for (const mode of ["failed", "folded", "result"] as const) {
    const tools = timeline(entries, [], mode).flatMap((r) =>
      r.kind === "tools" && !r.folded ? r.tools.map((t) => t.entryId) : [],
    );
    assert.deepEqual(tools, ["b", "c"]);
  }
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

const cwd = "D:\\客户 资料\\站点";
const absolute = `${cwd}\\src\\模拟 结果.txt`;
const relative = "src/模拟 结果.txt";

function writeEntry() {
  const e = Entry.parse({
    ...base,
    kind: "tool",
    entryId: "operation",
    toolCallId: "write",
    toolKind: "edit",
    title: "Edit src/app.ts",
    status: "completed",
    paths: [absolute],
    diffs: [{ path: relative, newText: "模拟任务已完成。\r\n" }],
  });
  assert.ok(e.kind === "tool");
  return e;
}
function permission() {
  const e = Entry.parse({
    ...base,
    kind: "approval",
    entryId: "request",
    approval: {
      status: "answered",
      requestId: "a",
      toolCallId: "write",
      toolKind: "edit",
      detailsMissing: false,
      title: "写入「模拟 结果.txt」？",
      paths: [relative],
      selected: "yes",
      options: [
        { optionId: "yes", kind: "allow_once", name: "仅这一次" },
        { optionId: "no", kind: "reject_once", name: "不允许" },
      ],
    },
  });
  assert.ok(e.kind === "approval");
  return e;
}
test("步骤按命令、路径、文件数、原始标题的优先顺序显示，保留英文原题", () => {
  const edit = writeEntry();
  assert.equal(stepLabel(edit, cwd).label, "新建了 src/模拟 结果.txt");
  assert.equal(stepLabel(edit, cwd).title, "Edit src/app.ts");
  const read = { ...edit, toolKind: "read", diffs: [], title: "Read file" };
  assert.equal(stepLabel(read, cwd).label, "读了 src/模拟 结果.txt");
  assert.equal(searchRows(timeline([read], [], "all", false, cwd), "模拟 结果.txt").length, 1);
  assert.equal(stepLabel({ ...read, paths: [] }, cwd).label, "读了 Read file");
  assert.equal(
    stepLabel({ ...read, paths: [relative, absolute, "说明.md"] }, cwd).label,
    "读了 2 个文件",
  );
  const command = 'type "D:\\客户 资料\\站点\\src\\模拟 结果.txt"';
  assert.equal(
    stepLabel({ ...read, command, toolKind: "execute" }, cwd).label,
    `运行了 ${command}`,
  );
  assert.equal(stepLabel({ ...edit, diffs: [] }, cwd).label, "改了 src/模拟 结果.txt");
  const outside = `D:\\客户 资料\\站点旧版\\${"a".repeat(600)}.txt`;
  assert.equal(stepLabel({ ...read, paths: [outside] }, cwd).subject, outside);
});
test("项目内路径用于显示和匹配，项目外、上级目录和同名前缀不会被截断", () => {
  assert.equal(displayPath("/var/tmp/project", "/var/tmp/project/模拟结果.txt"), "模拟结果.txt");
  assert.equal(projectPath(cwd, cwd), ".");
  assert.equal(displayPath(cwd, "d:/客户 资料/站点/./src/模拟 结果.txt"), relative);
  assert.equal(pathKey(cwd, absolute), pathKey(cwd, "SRC/模拟 结果.TXT"));
  assert.notEqual(pathKey("/dir", "/dir/A.txt"), pathKey("/dir", "a.txt"));
  assert.equal(displayPath("\\\\nas\\项目", "//NAS/项目/目录/稿件.doc"), "目录/稿件.doc");
  for (const path of [
    "/var/tmp/project2/模拟结果.txt",
    "/var/tmp/project/../other",
    "C:\\外部\\a",
    "../a",
  ]) {
    assert.equal(displayPath("/var/tmp/project", path), path);
  }
  assert.equal(relativeLabel(cwd, `Edit ${absolute}`), "Edit src\\模拟 结果.txt");
  assert.equal(
    relativeLabel("/dir/a.b", "写入「/dir/a.b/模拟结果.txt」？"),
    "写入「模拟结果.txt」？",
  );
  assert.equal(relativeLabel("/dir/a.b", "Edit /dir/aXb/other"), "Edit /dir/aXb/other");
  assert.equal(relativeLabel("/dir", "Read /other/dir/a"), "Read /other/dir/a");
});
test("同一轮相邻的答复和工具合为一步，文件通知先到或后到、路径格式不同都不重复", () => {
  const edit = writeEntry(),
    approval = permission();
  const file: Entry = {
    ...base,
    kind: "file",
    entryId: "file",
    path: "d:/客户 资料/站点/SRC/模拟 结果.TXT",
  };
  for (const entries of [
    [edit, approval, file],
    [file, approval, edit],
    [edit, file, approval],
  ]) {
    const rows = timeline(entries, [], "all", false, cwd);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row?.kind === "approval");
    assert.equal(row.text, "同意了 新建 src/模拟 结果.txt");
    assert.equal(row.entry.tool, edit);
    assert.equal(locate(rows, entries, edit.entryId), 0);
    assert.equal(locate(rows, entries, approval.entryId), 0);
    assert.deepEqual(liveChanges(entries, "t", cwd), [
      { path: relative, kind: "added", binary: false, additions: 1, deletions: 0 },
    ]);
  }
  assert.equal(displayEntries([edit, { ...file, turnId: "next" }], cwd).length, 2);
  assert.equal(displayEntries([{ ...edit, diffs: [], toolKind: "read" }, file], cwd).length, 2);
  assert.equal(displayEntries([edit, text(2, "继续"), approval], cwd).length, 3);
  assert.equal(displayEntries([edit, { ...approval, turnId: "next" }], cwd).length, 2);
  assert.equal(
    displayEntries([edit, { ...edit, entryId: "b", toolCallId: "new" }, approval], cwd).length,
    3,
  );
  assert.equal(displayEntries([file, { ...file, path: relative }], cwd).length, 1);
});
test("同意、拒绝和未知答复只认转接器提供的选项，等待中不宣称已获准", () => {
  const e = permission();
  const a = { ...e.approval, toolKind: "execute", command: "rm -rf demo", selected: "no" };
  assert.equal(responseLabel({ ...e, approval: a }, cwd).label, "没同意 运行 rm -rf demo");
  assert.equal(
    responseLabel({ ...e, approval: { ...a, selected: "invalid" } }, cwd).label,
    "已答复 运行 rm -rf demo",
  );
  assert.equal(
    responseLabel({ ...e, approval: { ...a, selected: "yes", automatic: true } }, cwd).label,
    "自动同意了 运行 rm -rf demo",
  );
  const wait = { ...e, approval: { ...a, status: "pending" as const, selected: undefined } };
  assert.deepEqual(timeline([writeEntry(), wait], [], "all", false, cwd), []);
});
test("只看结果保留插话前回答和最后回答，折叠绝不包住失败或等待中的步骤", () => {
  const entries: Entry[] = [
    { ...text(1, "中间"), messageId: "first" },
    call("ok"),
    text(2, "答"),
    text(3, "复"),
    { ...text(4, "再问"), role: "steering" },
    call("pending", "pending"),
    text(5, "后来"),
  ];
  assert.deepEqual(
    timeline(entries, [], "result")
      .filter((r) => r.kind === "message")
      .map((r) => r.text),
    ["答复", "再问", "后来"],
  );
  for (const mode of ["all", "failed", "folded", "result"] as const) {
    const rows = timeline(
      [
        ...Array.from({ length: 90 }, (_, i) => call(String(i))),
        call("err", "failed"),
        call("wait", "pending"),
        call("ok"),
      ],
      [],
      mode,
    );
    assert.deepEqual(
      rows.flatMap((r) =>
        r.kind === "tools" && !r.folded
          ? r.tools.filter((t) => t.status !== "completed").map((t) => t.entryId)
          : [],
      ),
      ["err", "wait"],
    );
  }
});

test("同一行的多个片段按实际出现次数跳转，旧页不在场时只定位到目标", async () => {
  const { visibleMatch } = await import("./find.ts");
  const entries = [text(1, "处处"), text(2, "此处")];
  const matches = [
    { entryId: "1", count: 2 },
    { entryId: "2", count: 1 },
  ];
  assert.deepEqual(visibleMatch(matches, 2, timeline(entries, [], "all"), entries), {
    match: { row: 0, occurrence: 2 },
  });
  const tail = entries.slice(1);
  assert.deepEqual(visibleMatch(matches, 2, timeline(tail, [], "all"), tail), {
    match: { row: 0, occurrence: 0 },
  });
  assert.deepEqual(visibleMatch(matches, 0, timeline(tail, [], "all"), tail), { target: "1" });
});
