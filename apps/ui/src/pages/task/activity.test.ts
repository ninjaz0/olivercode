import assert from "node:assert/strict";
import test from "node:test";
import { type Entry, safeTitle, type Task, windowTitle } from "@olivercode/contracts";
import { Announcements, notices } from "./activity.ts";

const task = { taskId: "a", turnId: "t", state: "running", title: "秘密" } as Task;
const base = { taskId: task.taskId, turnId: task.turnId, at: 0 };
const message = (id: string, role = "assistant") =>
  ({ ...base, entryId: id, kind: "message", messageId: id, text: id, role }) as Entry;
const step = {
  ...base,
  kind: "tool",
  rawInputTruncated: false,
  detailsMissing: false,
  paths: [],
  diffs: [],
  toolCallId: "c",
  title: "检查文件",
  entryId: "op",
  status: "in_progress",
} as Entry;
test("按真实步骤和完成的消息播报，不读推理或最终回复，不播报其他轮次", () => {
  const entries = [message("说明"), message("想法", "thought"), step, message("最终回复")];
  assert.deepEqual(
    notices(task, entries, "steps").map((x) => x.text),
    ["正在做", "说明", "检查文件"],
  );
  assert.equal(notices(task, entries, "messages").length, 2);
  assert.equal(notices(task, entries, "status").length, 1);
  assert.equal(notices(task, entries, "off").length, 0);
  assert.equal(notices({ ...task, turnId: "新" }, entries, "steps").length, 1);
  assert.equal(notices({ ...task, state: "completed" }, entries, "steps").length, 1);
  assert.equal(notices(task, [message("最后"), message("想法", "thought")], "steps").length, 1);
});
test("待同意先到概要再到详情、重连时只报一次，请求变了会再报", () => {
  const q = { ...task, state: "awaiting_approval", pending: "操作" } as Task;
  const approval = {
    ...base,
    entryId: "1",
    kind: "approval",
    approval: {
      status: "pending",
      requestId: "r",
      title: "检查",
      rawInputTruncated: false,
      detailsMissing: false,
      paths: [],
      diffs: [],
      options: [],
    },
  } as Entry;
  const reader = new Announcements();
  assert.equal(reader.take(q, undefined, "steps").length, 1);
  assert.deepEqual(reader.take(q, [approval], "steps"), []);
  assert.deepEqual(reader.take(q, [approval], "steps"), []);
  assert.equal(reader.take(q, [{ ...approval, entryId: "2" }], "steps").length, 1);
  assert.equal(reader.take({ ...q, turnId: "next" }, [approval], "status").length, 1);
});
test("标题只允许固定任务状态，关掉后不外露", () => {
  assert.equal(safeTitle(windowTitle("running"), true), "OliverCode · 正在做");
  assert.equal(safeTitle(windowTitle("running"), false), "OliverCode");
  assert.equal(safeTitle("OliverCode · 秘密", true), "OliverCode");
});
