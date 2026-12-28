/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Entry, Task } from "@olivercode/contracts";
import { taskForRoute } from "../pages/tools/openAsTool.ts";
import { currentRoute, go } from "./route.ts";
import type { AppState } from "./store.ts";
import { openTaskAsTool } from "./taskTool.ts";
import { noticeOf, titleInsets } from "./window.ts";

test("两端留出系统按钮的位置，保留桌面给出的更宽边界", () => {
  const titleBar = { left: 0, right: 0, height: 32 };
  assert.deepEqual(titleInsets({ platform: "darwin", titleBar }), {
    left: 80,
    right: 0,
    height: 48,
  });
  assert.deepEqual(titleInsets({ platform: "win32", titleBar }), {
    left: 0,
    right: 138,
    height: 48,
  });
  const larger = { left: 12, right: 155, height: 64 };
  assert.deepEqual(titleInsets({ platform: "win32", titleBar: larger }), larger);
  assert.deepEqual(titleInsets({ platform: "linux", titleBar }), { ...titleBar, height: 48 });
});
test("软件内提示只显示标题、内容和查看入口，缺字段和未知事件一律忽略", () => {
  const event = {
    type: "notice",
    title: "删除文件",
    body: "请查看",
    taskId: "demo",
    command: "approve",
  };
  assert.deepEqual(noticeOf(event), { taskId: "demo", message: "删除文件  请查看" });
  for (const invalid of [
    null,
    { ...event, type: "preview" },
    { ...event, taskId: "" },
    { ...event, title: 42 },
    { ...event, body: {} },
    { ...event, title: "", body: "   " },
  ]) {
    assert.equal(noticeOf(invalid), undefined);
  }
  const long = noticeOf({ ...event, title: "📝".repeat(50), body: "长".repeat(1000) });
  assert.ok(long?.message.includes("…"));
  assert.ok(long?.message.isWellFormed());
  assert.ok((long?.message.length ?? Infinity) < 100);
});

const task = Task.parse({
  taskId: "demo",
  turnId: "1",
  title: "分类",
  projectDir: "D:\\工作",
  workDir: "D:\\工作",
  state: "completed",
  agentId: "demo",
  createdAt: 1,
  updatedAt: 2,
  quota: { kind: "unknown" },
  permission: "ask",
});
function message(role: string, text: string) {
  return Entry.parse({
    kind: "message",
    role,
    text,
    at: 0,
    taskId: task.taskId,
    turnId: "1",
    entryId: role,
    attachments: [{ type: "file", path: "D:\\工作\\样本" }],
  });
}
function fixture(entries: Entry[]) {
  const state: AppState = {
    ready: true,
    tasks: new Map([[task.taskId, task]]),
    sides: new Map(),
    groups: new Map(),
    agents: new Map(),
    projects: new Map(),
    details: new Map([[task.taskId, { entries, turns: [], queue: [] }]]),
  };
  return { open: async () => {}, get: () => state };
}
test("存成工具只提取最初的用户请求，丢弃附件、后续追问和回复", async () => {
  const store = fixture([
    message("thought", "不应出现在工具里"),
    message("user", "按月分类"),
    message("assistant", "回复"),
    message("user", "第二条"),
  ]);
  await openTaskAsTool(store, task);
  assert.deepEqual(taskForRoute(currentRoute()), {
    title: "分类",
    text: "按月分类",
    agentId: "demo",
    permission: "ask",
  });
});
test("任务已删除、换轮、缺原话或读取期间换页时不打开错的工具", async () => {
  go({ page: "new" });
  const before = currentRoute();
  const store = fixture([message("assistant", "不是用户写的")]);
  await assert.rejects(openTaskAsTool(store, task), /missing_request/);
  await assert.rejects(openTaskAsTool(store, { ...task, turnId: "other" }), /changed/);
  await assert.rejects(openTaskAsTool(store, { ...task, taskId: "gone" }), /not_found/);
  assert.equal(currentRoute(), before);
  const pending = openTaskAsTool(fixture([message("user", "迟到的结果")]), task);
  go({ page: "settings" });
  await pending;
  assert.equal(currentRoute().page, "settings");
});
