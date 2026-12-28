/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, Project, Task } from "@olivercode/contracts";
import { batches, waitingItems } from "../../app/batches.ts";
import { taskList } from "../../app/list.ts";
import type { AppState } from "../../app/store.ts";
import { issue } from "../../composer/model.ts";
import { MockEngine } from "../../mock/engine.ts";
import { boardGroups } from "../board/model.ts";
import { copyList } from "../settings/copyList.ts";
import { checkTask, copyError, originalMissing, selected, writeCount } from "./copies.ts";

const projectDir = "D:\\咖啡";
const first = Task.parse({
  taskId: "a",
  title: "改首页",
  agentId: "codex",
  batchId: "pair",
  projectDir,
  workDir: "D:\\副本\\A",
  turnId: "first",
  state: "completed",
  workspace: { kind: "copy", method: "files", state: "ready" },
  quota: { kind: "unknown" },
  createdAt: 0,
  updatedAt: 100,
});
const second: Task = { ...first, taskId: "b", agentId: "claude", workDir: "D:\\副本\\B" };
const third: Task = { ...first, taskId: "c", agentId: "anti", workDir: "D:\\副本\\C" };
function state(...items: Task[]): AppState {
  return {
    ready: true,
    tasks: new Map(items.map((t) => [t.taskId, t])),
    projects: new Map([
      [projectDir, Project.parse({ projectDir, trusted: true, recoveryPending: false })],
    ]),
    groups: new Map(),
    sides: new Map(),
    agents: new Map(),
    details: new Map(),
  };
}

test("同批在三种侧栏里合成一行，展开能逐个选，做完只算一个等你，指挥台仍保留各格", () => {
  const s = state(first, second, third);
  const sidebar = AppSettings.parse({}).sidebar;
  for (const group of ["progress", "group", "folder"] as const) {
    const rows = taskList(s, { ...sidebar, group }, false, new Set());
    assert.equal(rows.length, 2);
    assert.ok(rows[1] && "batch" in rows[1] && rows[1].batch?.picking);
    const open = taskList(s, { ...sidebar, group }, false, new Set([rows[1].key]));
    assert.deepEqual(open.slice(2), [first, second, third]);
  }
  assert.equal(waitingItems(s.tasks).length, 1);
  const board = boardGroups(s.tasks, ["c", "a", "b"], true);
  assert.deepEqual(board.shown, [third, first, second]);
  assert.equal(board.waiting.length, 1);
  assert.equal(board.done.length, 0);
});
test("失败、停止、方案、审批不冒充完成，剩一份、跨项目和旁边问不成批", () => {
  for (const other of [
    { ...second, state: "failed" },
    { ...second, state: "stopped" },
    { ...second, planReady: "plan" },
    { ...second, state: "awaiting_approval" },
  ] as Task[]) {
    const group = batches(state(first, other).tasks).get("pair");
    assert.ok(group && !group.picking && group.finished === 1);
  }
  for (const other of [
    { ...second, box: "settled" },
    { ...second, projectDir: "D:\\其他" },
    { ...second, sideOf: "a" },
  ] as Task[]) {
    assert.equal(batches(state(first, other).tasks).size, 0);
  }
  assert.ok(batches(state(first, { ...second, projectDir: "d:/咖啡/" }).tasks).has("pair"));
});
test("不同文件的覆盖决定独立，取消勾选的路径绝不进覆盖清单", () => {
  const files = ["mine", "replace", "unchecked", "normal"].map((path) => ({
    change: { kind: "modified" as const, path, binary: false },
    same: false,
    conflict: path !== "normal",
  }));
  assert.deepEqual(selected(files, new Set(), new Set()), { paths: ["normal"], overwrite: [] });
  const review = {
    action: "put" as const,
    task: first,
    conflicts: [],
    preview: {
      type: "put_back_preview" as const,
      files: files.map((f) => ({ ...f, same: !f.conflict })),
      skipped: [],
    },
  };
  assert.equal(writeCount(review, ["normal"]), 0);
  assert.equal(writeCount(review, ["normal", "replace"]), 1);
  assert.equal(writeCount({ ...review, conflicts: ["normal"] }, ["normal"]), 1);
  assert.deepEqual(
    selected(files, new Set(["unchecked"]), new Set(["unchecked", "replace", "outside"])),
    { paths: ["replace", "normal"], overwrite: ["replace"] },
  );
});
test("已审阅的任务换轮、换目录、丢失信任或正在恢复时不能写", () => {
  const s = state(first);
  assert.equal(checkTask(s, first, "put"), first);
  for (const t of [
    { ...first, turnId: "later" },
    { ...first, workDir: "elsewhere" },
    { ...first, planReady: "plan" },
  ])
    assert.throws(() => checkTask(state(t), first, "pick"));
  assert.throws(() => checkTask({ ...s, projects: new Map() }, first, "put"), /untrusted_project/);
  assert.throws(
    () =>
      checkTask(
        {
          ...s,
          projects: new Map([
            [projectDir, Project.parse({ projectDir, trusted: true, recoveryPending: true })],
          ]),
        },
        first,
        "put",
      ),
    /recovery_pending/,
  );
  assert.match(copyError({ code: "project_busy" }), /原文件夹/);
  assert.match(copyError(new Error("copy_removed")), /单独/);
});
async function pick(engine: MockEngine) {
  const items = await engine.request({ type: "tasks" });
  assert.ok(items.type === "tasks");
  const peers = items.tasks
    .filter((t) => t.batchId === "winter" && t.taskId !== "winter-a")
    .map(({ taskId, updatedAt, turnId }) => ({ taskId, updatedAt, turnId }));
  return issue(engine, {
    type: "put_back",
    taskId: "winter-a",
    paths: ["首页.html"],
    pick: { batchId: "winter", peers },
  });
}
test("部分放回只记录实际收好的同伴，有人状态变了不会收起它", async () => {
  const e = new MockEngine("batch", false, true, { failure: "settle_partial" });
  const record = (await pick(e)).putBack;
  assert.equal(record?.partial, true);
  assert.equal(record?.written, 1);
  assert.deepEqual(record?.settled, ["winter-b"]);
  assert.deepEqual(record?.unchangedPeers, ["winter-c"]);
  const waiting = new MockEngine("batch", false, true, { failure: "plan" });
  await assert.rejects(pick(waiting), /source_changed/);
});
test("清理按工作目录核对占用，跳过没放回的、正在做的和待看的方案，未知大小不当零", () => {
  const base = {
    taskId: "a",
    projectDir,
    workDir: "d:/副本/a",
    method: "files" as const,
    lastUsedAt: 0,
    unsaved: false,
  };
  const saved = { ...base, taskId: "gone", workDir: "D:\\副本\\D", bytes: 350 };
  const copies = [
    base,
    { ...base, workDir: second.workDir, taskId: "b", unsaved: true },
    { ...base, workDir: third.workDir, taskId: "c" },
    saved,
  ];
  const result = copyList(
    copies,
    state({ ...first, taskId: "shared", state: "running" }, second, { ...third, planReady: "plan" })
      .tasks,
  );
  assert.deepEqual(result, { busy: 2, unsaved: 1, total: 350, unknown: true, eligible: [saved] });
});
test("模拟引擎与真实副本行为一致，部分放回不记为全部完成，清掉后仍能逐次退回", async () => {
  const engine = new MockEngine("cpdone");
  const taskId = "done";
  const read = async () => {
    const r = await engine.request({ type: "conversation", taskId });
    assert.ok(r.type === "conversation" && r.task.workspace.kind === "copy");
    return r.task.workspace;
  };
  await issue(engine, { type: "put_back", taskId, paths: ["首页.html"] });
  assert.equal((await read()).putBackAt, undefined);
  await issue(engine, {
    type: "put_back",
    taskId,
    paths: ["首页.html", "脚本/价目.js", "样式/样式.css", "说明.md"],
  });
  assert.ok((await read()).putBackAt);
  await issue(engine, { type: "remove_copy", taskId });
  assert.equal((await read()).state, "removed");
  assert.ok((await read()).canUndoPutBack);
  await issue(engine, { type: "undo_put_back", taskId });
  assert.ok((await read()).canUndoPutBack);
  await issue(engine, { type: "undo_put_back", taskId });
  assert.equal((await read()).canUndoPutBack, false);
  await assert.rejects(issue(engine, { type: "undo_put_back", taskId }), /no_put_back/);
});

test("退回依据引擎保存的记录，只拿回这次收好的同伴，不覆盖手动操作", async () => {
  const e = new MockEngine("batch", false, true, { failure: "three" });
  const put = await pick(e);
  const current = await e.request({ type: "conversation", taskId: "winter-a" });
  assert.ok(current.type === "conversation" && current.task.workspace.kind === "copy");
  assert.deepEqual(current.task.workspace.lastPutBack, put.putBack);
  await issue(e, { type: "set_box", taskId: "winter-b", box: "active" });
  await issue(e, { type: "set_box", taskId: "winter-b", box: "settled" });
  await assert.rejects(
    issue(e, { type: "undo_put_back", taskId: "winter-a", putBackId: "stale" }),
    /source_changed/,
  );
  await issue(e, { type: "undo_put_back", taskId: "winter-a", putBackId: put.putBack?.id });
  const result = await e.request({ type: "tasks" });
  assert.ok(result.type === "tasks");
  assert.equal(result.tasks.find((t) => t.taskId === "winter-b")?.box, "settled");
  assert.equal(result.tasks.find((t) => t.taskId === "winter-c")?.box, "active");
});

test("副本丢失也会标记 folderMissing，只在原目录真的丢失时要求重新选位置", async () => {
  const engine = new MockEngine("cpdone", false, true, { failure: "copy_missing" });
  const taskId = "done";
  await assert.rejects(engine.request({ type: "put_back_preview", taskId }), /invalid_copy/);
  const result = await engine.request({ type: "conversation", taskId });
  assert.ok(result.type === "conversation" && result.task.workspace.kind === "copy");
  const missing = result.task;
  assert.equal(missing.folderMissing, true);
  assert.equal(result.task.workspace.state, "missing");
  assert.equal(originalMissing(missing, false), false);
  assert.equal(originalMissing(missing, true), true);
  assert.equal(originalMissing({ ...first, folderMissing: true }), true);
  const listed = await engine.request({ type: "copies" });
  assert.ok(
    listed.type === "copies" &&
      listed.copies.some((c) => c.taskId === taskId && c.unsaved && c.bytes === undefined),
  );
  assert.match(copyError(new Error("no_space")), /磁盘空间/);
  assert.match(copyError(new Error("unsafe_parent")), /不能安全/);
});
