import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const start = (projectDir: string) =>
  ({
    type: "create",
    projectDir,
    taskId: "t",
    agentId: "test",
    commandId: "start",
    text: "开始",
    permission: "all",
    batchId: "batch",
  }) as const;
const move = (projectDir: string, turnId: string) =>
  ({
    type: "move_task",
    projectDir,
    taskId: "t",
    turnId,
    commandId: "move",
    newTaskId: "new",
  }) as const;
const side = {
  type: "ask_side",
  taskId: "t",
  commandId: "ask",
  newTaskId: "s",
  text: "旁问",
} as const;
const rename = { type: "rename", taskId: "t", commandId: "title", title: "已改名" } as const;

test("handoff starts dormant in the selected folder, never forks its old cursor, and leaves undo with the old files", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "same", text: "改过" },
        { op: "text", text: "原回答" },
        { op: "cursor" },
      ],
      [],
      [{ op: "echo" }],
    ],
  });
  const dest = join(f.root, "新地方");
  mkdirSync(dest);
  writeFileSync(join(f.projectDir, "same"), "原文");
  writeFileSync(join(dest, "same"), "别动");
  await f.trust();
  await f.send(start(f.projectDir));
  const { task } = await f.wait("completed");
  await f.send(rename);
  await f.send({ type: "pin", commandId: "pin", taskId: "t", pinned: true });
  await f.send(side);
  await f.wait("completed", "s");
  const cmd = move(dest, task.turnId);
  await assert.rejects(f.send(cmd), /untrusted_project/);
  await f.trust(dest);
  await assert.rejects(f.send({ ...cmd, turnId: "stale" }), /changed/);
  await assert.rejects(f.send({ ...cmd, projectDir: f.projectDir }), /same_project/);
  const [a, b] = await Promise.all([f.send(cmd), f.send(cmd)]);
  assert.deepEqual(a, b);
  assert.ok(a.type === "receipt" && a.status === "done" && a.taskId === "new");
  await f.reopen();
  assert.deepEqual(await f.send(cmd), a);
  const old = (await f.conversation()).task;
  assert.equal(old.box, "archived");
  assert.equal(old.batchId, undefined);
  assert.equal((await f.conversation("s")).task.box, "archived");
  const copy = await f.conversation("new");
  assert.equal(copy.task.workDir, realpathSync.native(dest));
  assert.equal(copy.task.title, rename.title);
  assert.equal(copy.task.batchId, "batch");
  assert.ok(copy.task.pinned);
  assert.equal(copy.task.permission, "ask");
  assert.equal(copy.task.forkedFrom, "t");
  assert.equal(copy.task.sessionId, undefined);
  assert.ok(copy.turns.every((turn) => !turn.before && !turn.after && !turn.sessionId));
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 2);
  await f.send({ type: "send", taskId: "new", commandId: "do", text: "接着做" });
  const reply = (await f.wait("completed", "new")).entries.at(-1);
  assert.ok(
    reply?.kind === "message" && reply.text.includes("原回答") && reply.text.endsWith("接着做"),
  );
  assert.ok(!trace(f.agentDir).some((l) => l.startsWith("fork ") || l.startsWith("resume ")));
  await f.send({ type: "set_box", taskId: "t", commandId: "open", box: "active" });
  assert.equal((await f.conversation("s")).task.box, "active");
  const undo = await f.send({ type: "undo", commandId: "undo", taskId: "t", turnId: task.turnId });
  assert.ok(undo.type === "receipt" && undo.status === "done");
  assert.equal(readFileSync(join(f.projectDir, "same"), "utf8"), "原文");
  assert.equal(readFileSync(join(dest, "same"), "utf8"), "别动");
});

test("scheduled tasks can be renamed or relocated as a family but never silently retargeted", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "text", text: "old" }, { op: "cursor" }]],
    readTurn: [{ op: "question" }],
  });
  await f.trust();
  await f.send({ ...start(f.projectDir), scheduleId: "clock" });
  const { task } = await f.wait("completed");
  await f.send(side);
  await f.wait("awaiting_answer", "s");
  const dest = join(f.root, "搬家");
  mkdirSync(dest);
  await f.trust(dest);
  await assert.rejects(f.send(move(dest, task.turnId)), /schedule_in_use/);
  await assert.rejects(f.send({ ...move(dest, task.turnId), taskId: "s" }), /unsupported/);
  await f.send(rename);
  await f.send({ ...rename, commandId: "side-title", taskId: "s", title: "单独名字" });
  await f.send({ type: "stop", commandId: "stop", taskId: "s" });
  await f.wait("stopped", "s");
  const root = join(f.root, "重命名");
  renameSync(f.projectDir, root);
  await f.trust(root);
  const r = await f.send({
    type: "relocate",
    scope: "task",
    projectDir: root,
    commandId: "relocate",
    taskId: "t",
  });
  assert.ok(r.type === "receipt" && r.status === "done");
  const parent = (await f.conversation()).task;
  const anchor = (await f.conversation()).entries.find((e) => e.kind === "cursor");
  assert.ok(anchor?.kind === "cursor" && !anchor.cursor.canFork);
  await assert.rejects(
    f.send({
      type: "fork",
      commandId: "fork-before-move",
      taskId: "t",
      newTaskId: "other",
      cursorId: anchor.cursor.cursorId,
      text: "new",
    }),
    /unsupported/,
  );
  assert.equal(parent.title, rename.title);
  assert.equal(parent.scheduleId, "clock");
  assert.equal(parent.batchId, "batch");
  assert.equal(parent.permission, "ask");
  const other = (await f.conversation("s")).task;
  assert.equal(other.title, "单独名字");
  assert.equal(other.sideOf, "t");
  for (const current of [parent, other]) {
    assert.equal(current.workDir, realpathSync.native(root));
    assert.equal(current.sessionId, undefined);
  }
});

test("a changed copy blocks handoff until put back; the clean copy and its owner stay together", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "write", name: "copy", text: "副本" }]],
    readTurn: [{ op: "question" }],
  });
  await f.trust();
  const dest = join(f.root, "另外");
  mkdirSync(dest);
  await f.trust(dest);
  await f.send({ ...start(f.projectDir), copy: {} });
  const { task } = await f.wait("completed");
  await f.send(rename);
  const cmd = move(dest, task.turnId);
  await f.send(side);
  await f.wait("awaiting_answer", "s");
  await assert.rejects(f.send(cmd), /task_busy/);
  await f.send({ type: "stop", commandId: "stop", taskId: "s" });
  await f.wait("stopped", "s");
  await assert.rejects(f.send(cmd), /unsaved_copy/);
  assert.equal((await f.conversation()).task.box, "active");
  await assert.rejects(f.conversation("new"), /not_found/);
  await f.send({ type: "put_back", taskId: "t", commandId: "return" });
  const receipt = await f.send(cmd);
  assert.ok(receipt.type === "receipt" && receipt.status === "done");
  assert.equal((await f.conversation("new")).task.workspace.kind, "folder");
  assert.equal((await f.conversation()).task.workDir, task.workDir);
  assert.equal((await f.conversation("s")).task.workDir, task.workDir);
  assert.equal(readFileSync(join(task.workDir, "copy"), "utf8"), "副本");
  assert.equal((await f.conversation("new")).task.title, "已改名");
});
