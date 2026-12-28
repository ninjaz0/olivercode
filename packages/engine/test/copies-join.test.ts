import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./fixture.ts";

const start = (projectDir: string, extra: object = {}) =>
  ({
    type: "create",
    projectDir,
    taskId: "t",
    agentId: "test",
    commandId: "start",
    text: "单独做",
    copy: {},
    ...extra,
  }) as const;
const failure = (response: object) => ("error" in response ? response.error : undefined);

test("a branch from a copy keeps working on that copy's files, not on the folder", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a.txt", text: "第一轮" },
        { op: "text", text: "写了 a" },
      ],
      [{ op: "write", name: "b.txt", text: "另一份写的" }],
    ],
  });
  await f.trust();
  await f.send(start(f.projectDir));
  const { task } = await f.wait("completed");
  await f.send({ type: "branch", commandId: "branch", taskId: "t", newTaskId: "other" });
  const other = (await f.conversation("other")).task;
  assert.equal(other.workDir, task.workDir);
  assert.deepEqual(other.workspace, task.workspace);
  await f.send({ type: "send", commandId: "go", taskId: "other", text: "接着写" });
  await f.wait("completed", "other");
  assert.equal(readFileSync(join(task.workDir, "b.txt"), "utf8"), "另一份写的");
  assert.equal(existsSync(join(f.projectDir, "a.txt")), false);
  assert.equal(existsSync(join(f.projectDir, "b.txt")), false);
  // Deleting one of the two leaves the files for the other.
  await f.send({ type: "delete", commandId: "delete", taskId: "t" });
  assert.equal(existsSync(join(task.workDir, "a.txt")), true);
  // Putting back from the one that is left brings both turns.
  await f.send({ type: "put_back", commandId: "back", taskId: "other" });
  assert.equal(readFileSync(join(f.projectDir, "a.txt"), "utf8"), "第一轮");
  assert.equal(readFileSync(join(f.projectDir, "b.txt"), "utf8"), "另一份写的");
});
test("a branch with its own copy starts from the folder and waits for the first message", async (t) => {
  const f = await fixture(t, { turns: [[], [{ op: "write", name: "new.txt", text: "新" }]] });
  writeFileSync(join(f.projectDir, "old.txt"), "旧");
  await f.trust();
  await f.create();
  const { task } = await f.wait("completed");
  const receipt = await f.send({
    type: "branch",
    commandId: "branch",
    taskId: "t",
    newTaskId: "other",
    copy: {},
  });
  assert.equal(receipt.type === "receipt" && receipt.status, "done");
  const other = (await f.conversation("other")).task;
  assert.equal(other.state, "completed");
  assert.ok(other.workspace.kind === "copy" && other.workspace.state === "ready");
  assert.notEqual(other.workDir, task.workDir);
  assert.equal(readFileSync(join(other.workDir, "old.txt"), "utf8"), "旧");
  await f.send({ type: "send", commandId: "go", taskId: "other", text: "写" });
  await f.wait("completed", "other");
  assert.equal(existsSync(join(f.projectDir, "new.txt")), false);
});
test("a branch whose copy cannot be made leaves no task behind", async (t) => {
  const f = await fixture(t, { turns: [[]] }, 3, undefined, { maxFileBytes: 64 });
  await f.trust();
  await f.create();
  await f.wait("completed");
  writeFileSync(join(f.projectDir, "big.bin"), "x".repeat(4096));
  const response = await f.send({
    type: "branch",
    commandId: "branch",
    taskId: "t",
    newTaskId: "other",
    copy: {},
  });
  assert.equal(response.type === "receipt" && response.status, "failed");
  assert.equal(failure(response), "too_large");
  await assert.rejects(f.conversation("other"));
  const tasks = await f.send({ type: "tasks" });
  assert.deepEqual(tasks.type === "tasks" && tasks.tasks.map((x) => x.taskId), ["t"]);
});
test("a side question and an accepted plan follow the copy they are about", async (t) => {
  const f = await fixture(t, {
    turns: [
      [{ op: "exitPlan", text: "1. 写 done.txt" }],
      [{ op: "text", text: "在副本里" }],
      [{ op: "write", name: "done.txt", text: "好了" }],
    ],
  });
  await f.trust();
  await f.send(start(f.projectDir, { mode: "plan" }));
  const { task } = await f.wait("completed");
  assert.ok(task.planReady);
  await f.send({
    type: "ask_side",
    commandId: "ask",
    taskId: "t",
    newTaskId: "side",
    text: "改了什么",
  });
  const side = (await f.wait("completed", "side")).task;
  assert.equal(side.workDir, task.workDir);
  assert.deepEqual(side.workspace, task.workspace);
  await f.send({
    type: "accept_plan",
    commandId: "accept",
    taskId: "t",
    entryId: task.planReady,
    newTaskId: "worker",
  });
  const worker = (await f.wait("completed", "worker")).task;
  assert.equal(worker.workDir, task.workDir);
  assert.equal(existsSync(join(f.projectDir, "done.txt")), false);
  assert.equal(readFileSync(join(task.workDir, "done.txt"), "utf8"), "好了");
});
test("nothing new starts on a copy that was removed", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  await f.send(start(f.projectDir));
  await f.wait("completed");
  await f.send({ type: "remove_copy", commandId: "remove", taskId: "t" });
  await assert.rejects(
    f.send({ type: "branch", commandId: "b1", taskId: "t", newTaskId: "other" }),
    /copy_removed/,
  );
  await assert.rejects(
    f.send({ type: "ask_side", commandId: "s1", taskId: "t", newTaskId: "side", text: "问" }),
    /copy_removed/,
  );
  const fresh = await f.send({
    type: "branch",
    commandId: "b2",
    taskId: "t",
    newTaskId: "other",
    copy: {},
  });
  assert.equal(fresh.type === "receipt" && fresh.status, "done");
});
