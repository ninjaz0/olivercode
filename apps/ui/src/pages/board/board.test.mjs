import assert from "node:assert/strict";
import test from "node:test";
import { Approval, Task } from "@olivercode/contracts";
import { once } from "../../composer/model.ts";
import { issue, operationFor } from "../settings/operations.ts";
import {
  approvalWarning,
  boardGroups,
  codeTail,
  pendingEntry,
  replyOnce,
  singleOption,
  visibleText,
} from "./model.ts";
import { answerOf, fieldsOf, formValues } from "./questions.ts";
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
test("只取最后六行写入内容，兼容 Windows 换行和超长行", () => {
  assert.equal(codeTail("1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n"), "2\n3\n4\n5\n6\n7");
  assert.equal(codeTail("x".repeat(1000000)).length, 4096);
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
