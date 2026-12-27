import assert from "node:assert/strict";
import test from "node:test";
import { Approval, Entry, Task } from "@olivercode/contracts";
import { once } from "../../composer/model.ts";
import { compare } from "../../diff/compare.ts";
import { issue, operationFor } from "../settings/operations.ts";
import {
  approvalSummary,
  approvalWarning,
  boardColumns,
  boardGroups,
  pendingEntry,
  replyOnce,
  singleOption,
  visibleText,
} from "./model.ts";
import { answerOf, fieldsOf, formValues } from "./questions.ts";
import { followPosition, logEntries, messageLine, stepOf, tailLines, writing } from "./steps.ts";
import { t } from "./text.ts";

const cwd = "D:\\资料";
const allow = { optionId: "ok", kind: "allow_once", name: "仅这一次" };
const approval = Approval.parse({
  requestId: "q",
  title: "处理文件",
  status: "pending",
  toolKind: "delete",
  command: "删除",
  paths: ["单据.txt"],
  detailsMissing: false,
  options: [allow],
});
const task = Task.parse({
  taskId: "t",
  projectDir: cwd,
  workDir: cwd,
  turnId: "turn",
  agentId: "fake",
  state: "awaiting_approval",
  createdAt: 0,
  updatedAt: 0,
  quota: { kind: "unknown" },
});
const entry = { kind: "approval", turnId: task.turnId, taskId: task.taskId, approval };

test("不从旧轮次、已取消、已作答、已存档或已换任务的记录发同意", () => {
  assert.equal(pendingEntry(task, [entry]), entry);
  const second = { ...entry, approval: { ...approval, requestId: "second" } };
  assert.equal(pendingEntry(task, [entry, second]), entry);
  for (const wrong of [
    { turnId: "older" },
    { taskId: "another" },
    { box: "archived" },
    { state: "stopped" },
    { state: "awaiting_answer" },
    { folderMissing: true },
  ]) {
    assert.equal(pendingEntry({ ...task, ...wrong }, [entry]), undefined);
  }
  for (const status of ["answered", "cancelled"])
    assert.equal(pendingEntry(task, [{ ...entry, approval: { ...approval, status } }]), undefined);
});
test("命令、路径和改动必须完整。隐藏字符、截断和不明确的许可不能快捷同意", () => {
  assert.equal(approvalWarning(approval, cwd), undefined);
  assert.equal(approvalWarning({ ...approval, rawInputTruncated: true }, cwd), t.truncated);
  const both = approvalWarning({ ...approval, rawInputTruncated: true, detailsMissing: true }, cwd);
  assert.ok(both.includes(t.truncated) && both.includes(t.vague));
  for (const patch of [
    { detailsMissing: true },
    { paths: [] },
    { paths: [" "] },
    { toolKind: "move", paths: [] },
    { toolKind: "execute", command: "  " },
    { toolKind: "edit", diffs: [] },
  ]) {
    assert.equal(approvalWarning({ ...approval, ...patch }, cwd), t.vague);
  }
  assert.equal(approvalWarning({ ...approval, paths: ["a\u202efile"] }, cwd), t.unusual);
  assert.equal(visibleText("a\u202efile"), "a\\u{202e}file");
  assert.equal(singleOption(approval, "allow_once").optionId, "ok");
  for (const options of [
    [{ ...allow, kind: "allow_always" }],
    [allow, { ...allow, optionId: "alt" }],
    [allow, { ...allow, kind: "reject_once" }],
  ]) {
    assert.equal(singleOption({ ...approval, options }, "allow_once"), undefined);
  }
});
test("右栏逐项列出待批文件，只在有清单且内容明确时省去命令", () => {
  const paths = Array.from({ length: 43 }, (_, i) => `发票/${i}.pdf`);
  const change = { path: "末尾.txt", newText: "末尾" };
  const summary = approvalSummary({ ...approval, paths, diffs: [change] }, cwd);
  assert.deepEqual(summary.paths, [...paths, change.path]);
  assert.equal(summary.command, undefined);
  assert.equal(summary.warning, undefined);
  const commandOnly = { ...approval, toolKind: "execute", command: "npm test", paths: [] };
  assert.deepEqual(approvalSummary(commandOnly, cwd), {
    command: "npm test",
    paths: [],
    warning: undefined,
  });
  const missing = approvalSummary({ ...approval, paths: [] }, cwd);
  assert.equal(missing.warning, t.vague);
  assert.equal(missing.command, approval.command);
  const vague = approvalSummary({ ...approval, detailsMissing: true }, cwd);
  assert.equal(vague.warning, t.vague);
  assert.equal(vague.command, approval.command);
  assert.equal(approvalSummary({ ...approval, command: " " }, cwd).warning, t.vague);
  const unknown = approvalSummary({ ...commandOnly, command: undefined, paths }, cwd);
  assert.equal(unknown.warning, t.vague);
  assert.deepEqual(unknown.paths, paths);
});

test("格子与右栏共用请求，回执早于事件到达也只发一次，失败可重试", async () => {
  const item = { ...entry };
  const op = operationFor(item);
  let sent = 0;
  const work = async () => ++sent;
  const broken = async () => {
    throw new Error("offline");
  };
  await assert.rejects(op.run(broken, true), /offline/);
  const both = await Promise.all([op.run(work, true), operationFor(item).run(work, true)]);
  assert.deepEqual(both, [true, false]);
  assert.equal(await op.run(work, true), false);
  assert.equal(sent, 1);
  assert.equal(operationFor({ ...item }).pending(), false);
});
test("任务页和指挥台共用同一个请求锁，跳过的操作不冒充成功，失败后可以重试", async () => {
  const key = JSON.stringify(["t", "q"]);
  const reply = { type: "approve", taskId: "t", requestId: "q", optionId: "ok" };
  const calls = [];
  const engine = {
    async request(command) {
      calls.push(command);
      return { type: "receipt", commandId: command.commandId, status: "done" };
    },
  };
  await once(engine, key, async () => {
    await assert.rejects(replyOnce(engine, reply), /reply_pending/);
    assert.equal(calls.length, 0);
  });
  await Promise.all([
    replyOnce(engine, reply),
    once(engine, key, async () => assert.fail("请求已由指挥台提交")),
  ]);
  assert.equal(calls.length, 1);
  await replyOnce(engine, { type: "answer", taskId: "t", requestId: "other", answer: null });
  assert.equal(calls.length, 2);
});

test("拒绝错误命令号、失败、冲突和不相干的回复", async () => {
  for (const response of [
    { type: "tasks" },
    { type: "receipt", commandId: "other", status: "done" },
    ...["conflict", "failed", "interrupted"].map((status) => ({
      type: "receipt",
      status,
      commandId: "id",
    })),
  ]) {
    await assert.rejects(
      issue({ request: async () => response }, { type: "stop", taskId: "t" }, "id"),
    );
  }
});
test("移走格子不隐藏等你处理。过滤无效、重复、非活动的编号，保留手选顺序", () => {
  const tasks = new Map(
    [
      task,
      { ...task, taskId: "q", state: "queued" },
      { ...task, taskId: "d", state: "completed" },
      { ...task, taskId: "a", box: "archived" },
    ].map((item) => [item.taskId, item]),
  );
  const groups = boardGroups(tasks, ["d", "q", "d", "gone", "a"], false);
  assert.deepEqual(
    groups.shown.map((x) => x.taskId),
    ["d", "q"],
  );
  assert.deepEqual(groups.waiting, [task]);
  assert.deepEqual(groups.hidden, [task]);
  assert.equal(groups.next[0].taskId, "q");
  assert.equal(groups.done[0].taskId, "d");
  assert.equal(boardGroups(tasks, [], true).shown.length, 0);
  assert.equal(boardGroups(tasks, [], false).shown.length, 3);
});
const tool = (patch = {}) =>
  Entry.parse({
    kind: "tool",
    entryId: "step",
    taskId: "t",
    turnId: "turn",
    at: 1,
    startedAt: 0,
    endedAt: 600,
    toolKind: "read",
    toolCallId: "one",
    title: "标题",
    status: "completed",
    ...patch,
  });

test("每步一行，文件、命令、图标和动词来自同一次操作", () => {
  const read = stepOf(tool({ paths: ["样式/样式.css"] }));
  assert.equal(read.label, "读了 样式/样式.css");
  assert.equal(read.icon, "file");
  assert.equal(read.elapsed, "0.6 秒");
  const paths = Array.from({ length: 43 }, (_, i) => `发票/${i}.pdf`);
  const move = stepOf(tool({ toolKind: "move", paths: [...paths, paths[0]] }));
  assert.equal(move.icon, "folder");
  assert.equal(move.label, "移动了 43 个文件");
  const cmd = stepOf(tool({ toolKind: "execute", command: "npm test", paths }));
  assert.equal(cmd.label, "运行了 npm test");
  assert.equal(cmd.icon, "term");
  assert.equal(
    stepOf(tool({ toolKind: "read", title: "46 张发票", endedAt: 31000 })).elapsed,
    "31 秒",
  );
  assert.equal(stepOf(tool({ status: "failed", paths: ["首页.html"] })).label, "出错了 首页.html");
});

test("新建和改动优先显示增减行数，多文件只汇总完整数字", () => {
  const create = { path: "脚本/价目.js", newText: "one\r\ntwo" };
  const update = { path: "首页.html", oldText: "old\n", newText: "new\nextra\n" };
  const edit = (diffs) => stepOf(tool({ toolKind: "edit", diffs }));
  assert.equal(edit([create]).label, "新建了 脚本/价目.js");
  assert.equal(edit([update]).label, "改了 首页.html");
  assert.deepEqual(edit([update]).change, { added: 2, removed: 1 });
  assert.equal(edit([update]).elapsed, undefined);
  assert.deepEqual(edit([update, create]).change, { added: 4, removed: 1 });
  const huge = edit([create, { ...update, newText: "x".repeat(200001) }]);
  assert.equal(huge.change, undefined);
  assert.equal(huge.elapsed, "0.6 秒");
});

test("步骤计划、用量和工具附带的文件事件不占过程行，仍保留独立改动", () => {
  const diff = { path: "首页.html", newText: "const a=0" };
  const live = tool({ toolKind: "edit", status: "in_progress", diffs: [diff] });
  const file = { entryId: "f", kind: "file", turnId: "turn", path: diff.path };
  const other = { ...file, entryId: "other", path: "说明.md" };
  const pending = { ...entry, entryId: "pending" };
  const log = logEntries(
    [{ kind: "plan" }, other, live, file, { kind: "usage" }, pending],
    pending,
  );
  assert.deepEqual(log, [other, live]);
  assert.equal(stepOf(live).label, "正在写 首页.html");
  assert.deepEqual(writing(log.at(-1)), diff);
  assert.equal(writing({ ...live, status: "completed" }), undefined);
  assert.deepEqual(logEntries([live, { ...file, turnId: "other" }]), [
    live,
    { ...file, turnId: "other" },
  ]);
  assert.equal(logEntries(Array(10000).fill(live)).length, 80);
});

test("待批工具只展示请求，不把未获准的改动写成正在做", () => {
  const wait = { ...entry, approval: { ...approval, toolCallId: "one" } };
  const live = tool({ toolKind: "delete", status: "pending", paths: approval.paths });
  const previous = { ...live, turnId: "previous" };
  const other = tool({ toolCallId: "two" });
  assert.deepEqual(logEntries([previous, other, live, wait], wait), [previous, other]);
  assert.deepEqual(logEntries([live, entry], entry), [live]);
});

test("AI 的摘要去掉标题、列表和行内 Markdown，保留负数、命令和原文", () => {
  assert.equal(
    messageLine("## **进展**\r\n- 写了 `a.js`\n  - 再检查一次"),
    "进展 写了 a.js 再检查一次",
  );
  assert.equal(messageLine("  -5 和 #102 以及 --help"), "-5 和 #102 以及 --help");
  assert.equal(messageLine(" - <script>"), "<script>");
});

test("高亮返回前触发的自动滚动不打断跟随，手动上翻后等用户回到底部", () => {
  const log = { scrollTop: 12, clientHeight: 180, scrollHeight: 192 };
  const previous = followPosition(null, log);
  assert.equal(previous, 12);
  log.scrollHeight += 94;
  assert.equal(followPosition(previous, log), 12);
  log.scrollTop = 0;
  assert.equal(followPosition(previous, log), null);
  log.scrollTop = 40;
  assert.equal(followPosition(null, log), null);
  log.scrollTop = 106;
  assert.equal(followPosition(null, log), 106);
});

test("共享代码视图保留最后六行、Windows 换行、行号、语法颜色及长行限制", () => {
  const source = { path: "代码.js", layout: "unified", tail: tailLines };
  const added = compare({ ...source, after: "1\r\n2\r\n3\r\n4\r\n5\r\n6\r\nconst a = 7\r\n" });
  assert.equal(added.rows.length, 6);
  assert.equal(added.rows[0].after.number, 2);
  assert.equal(added.rows.at(-1).after.tokens[0].style, "kw");
  const both = compare({ ...source, before: "a\n", after: "b\n" });
  assert.ok(both.rows[0].before && both.rows[1].after);
  const large = compare({ ...source, after: "x".repeat(1000000) }).rows[0].after;
  assert.ok(large.parts > 1);
  assert.ok(large.tokens.map((token) => token.text).join("").length <= 4096);
});

test("带说明的选择题显示标题，提交选项原值，保留布尔和数字默认值", () => {
  const inputs = fieldsOf({
    type: "object",
    required: ["style"],
    properties: {
      style: { type: "string", oneOf: [{ const: "plain", title: "简洁", description: "白底" }] },
      agree: { type: "boolean", default: false },
      copies: { type: "integer", default: 0 },
    },
  });
  assert.deepEqual(inputs[0].choices[0], { value: "plain", title: "简洁", description: "白底" });
  const values = formValues(inputs);
  assert.equal(answerOf(inputs, values.set("style", "简洁")), undefined);
  assert.deepEqual(answerOf(inputs, values.set("style", "plain")), {
    style: "plain",
    agree: false,
    copies: 0,
  });
});

test("按字段类型回答，检查必填、数字范围、单选、多选和不支持的表单", () => {
  const fields = fieldsOf({
    type: "object",
    required: ["name", "size"],
    properties: {
      name: { type: "string", maxLength: 2 },
      size: { type: "integer", minimum: 0, maximum: 3 },
      confirmed: { type: "boolean" },
      kind: { type: "string", enum: ["图", "文"] },
      many: { type: "array", items: { enum: ["甲", "乙"] } },
    },
  });
  const input = { name: "样例", size: "0", confirmed: "false", kind: "图", many: ["乙"] };
  assert.deepEqual(answerOf(fields, new Map(Object.entries(input))), {
    ...input,
    size: 0,
    confirmed: false,
  });
  for (const patch of [
    { name: " " },
    { name: "无法通过" },
    { size: "" },
    { size: "4" },
    { size: "1.5" },
    { kind: "图文" },
    { many: ["丙"] },
  ]) {
    assert.equal(answerOf(fields, new Map(Object.entries({ ...input, ...patch }))), undefined);
  }
  assert.equal(fieldsOf({ type: "object", properties: { x: { type: "object" } } }), undefined);
});

test("格子按可见任务数量占满一行，三项以上保留列数设置", () => {
  assert.equal(boardColumns(1, 3), 1);
  assert.equal(boardColumns(2, 3), 2);
  assert.equal(boardColumns(3, 2), 2);
  assert.equal(boardColumns(4, 3), 3);
});
test("指挥台使用任务页的步骤说明，合并同一操作的文件和答复", () => {
  const edit = tool({
    title: "Edit src/app.ts",
    toolKind: "edit",
    paths: ["D:\\资料\\src\\app.ts"],
    diffs: [{ path: "src/app.ts", newText: "a" }],
  });
  const a = {
    ...entry,
    approval: { ...approval, toolCallId: edit.toolCallId, status: "answered", selected: "ok" },
  };
  const f = { kind: "file", turnId: edit.turnId, entryId: "changed", path: "d:/资料/src/APP.ts" };
  const rows = logEntries([edit, a, f], undefined, cwd);
  assert.deepEqual(rows, [{ ...a, tool: edit }]);
  assert.equal(stepOf(edit, cwd).label, "新建了 src/app.ts");
  assert.equal(stepOf(edit, cwd).title, edit.title);
});
