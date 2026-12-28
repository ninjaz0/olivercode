/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Entry, Task } from "@olivercode/contracts";
import { isBusy } from "../../app/status.ts";
import { attachment, draftFor, message } from "../../composer/draft.ts";
import { createMockClient } from "../../mock/client.ts";
import { boardGroups } from "../board/model.ts";
import { askAbout, closeSide, quote, sideThread, workspaceReady } from "./side.ts";
import { proposal, timeline } from "./timeline.ts";

const task = Task.parse({
  taskId: "t",
  turnId: "turn",
  state: "completed",
  projectDir: "D:\\咖啡",
  workDir: "D:\\咖啡",
  agentId: "a",
  quota: { kind: "unknown" },
  createdAt: 1,
  updatedAt: 2,
});
test("只有本任务本轮写好的方案可同意，指挥台归入等你，退出时不算在做", () => {
  const waiting = { ...task, planReady: "p" };
  const entry = Entry.parse({
    kind: "plan",
    taskId: "t",
    turnId: "turn",
    at: 1,
    entryId: "p",
    steps: [],
    markdown: "1. 先读文件",
  });
  assert.equal(entry.kind, "plan");
  assert.equal(proposal(waiting, [entry]), entry);
  assert.equal(proposal({ ...waiting, state: "failed" }, [entry]), undefined);
  for (const patch of [
    { removed: true },
    { markdown: " \n" },
    { turnId: "other" },
    { taskId: "other" },
    { entryId: "old" },
  ]) {
    assert.equal(proposal(waiting, [{ ...entry, ...patch }]), undefined);
  }
  assert.equal(timeline([entry], [], "result")[0]?.text, entry.markdown);
  for (const markdown of [undefined, "", "  \t"]) {
    assert.deepEqual(timeline([{ ...entry, markdown }], [], "all", true), []);
  }
  const groups = boardGroups(new Map([["t", waiting]]), [], false);
  assert.deepEqual(groups.waiting, [waiting]);
  assert.deepEqual(groups.done, []);
  assert.equal(isBusy(waiting), false);
});
test("旁边问按原任务和问题保留草稿，关闭空白页后能找回上一次的问题", () => {
  const client = createMockClient();
  const sides = new Map([
    ["s", { ...task, taskId: "s", sideOf: "t" }],
    ["other", { ...task, taskId: "other", sideOf: "else" }],
  ]);
  const current = () => sideThread(client, task, sides);
  const main = draftFor(client, "t");
  main.insert("主对话");
  const initial = main.get();
  current().draft.insert("追问");
  current().selection.patch({ sideId: null });
  assert.equal(current().draft.get().text, "");
  closeSide(client, "t");
  assert.equal(current().draft.get().text, "追问");
  current().selection.patch({ sideId: null });
  askAbout(client, task, sides, "一段回答");
  closeSide(client, "t");
  assert.equal(current().list.length, 1);
  assert.equal(current().active, undefined);
  assert.deepEqual(message(current().draft.get()), { text: "一段回答", attachments: [] });
  assert.equal(main.get(), initial);
  assert.equal(sideThread(client, { ...task, taskId: "else" }, sides).draft.get().parts.length, 0);
});
test("放回对话的引用逐行标记，保留原文字、文件、光标和选区", () => {
  const client = createMockClient();
  const draft = draftFor(client, task.taskId);
  draft.insert("看一下");
  const file = { type: "file", path: "目录/资料.txt" } as const;
  draft.add(attachment(file));
  draft.patch({ start: 0, end: 2, direction: "backward" });
  quote(client, task.taskId, "第一行\r\n/goal 不是命令");
  assert.deepEqual(message(draft.get()), {
    text: "看一下\n引用\n> 第一行\n> /goal 不是命令",
    attachments: [file],
  });
  assert.deepEqual([draft.get().start, draft.get().end, draft.get().direction], [0, 2, "backward"]);
});
test("文件夹丢失、正在复制、副本已删除时不能对选区提问", () => {
  assert.ok(workspaceReady(task));
  assert.ok(!workspaceReady({ ...task, folderMissing: true }));
  for (const state of ["preparing", "missing", "removed", "ready"] as const)
    assert.equal(
      workspaceReady({
        ...task,
        workspace: { kind: "copy", method: "files", state, leftOut: [], canUndoPutBack: false },
      }),
      state === "ready",
    );
});
