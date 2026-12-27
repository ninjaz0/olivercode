import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type SnapshotOptions, Snapshots } from "@olivercode/snapshots";
import { fixture } from "./fixture.ts";

const taskId = "t";
const second = { type: "send", taskId, commandId: "second", text: "第二轮" } as const;
const rewind = { type: "rewind", taskId, commandId: "rewind", files: true } as const;
const write = (name: string, text: string) => ({ op: "write" as const, name, text });

test("rewind checks every touched path before changing anything, keeps unrelated edits and rebuilds retained history", async (t) => {
  const { projectDir, trust, create, send, wait, conversation, reopen } = await fixture(t, {
    turns: [
      [{ op: "text", text: "已完成前序" }, write("a", "one")],
      [write("a", "two"), write("b", "two")],
      [write("a", "three"), write("c", "three")],
      [{ op: "echo" }],
    ],
  });
  const local = (path: string) => join(projectDir, path);
  await trust();
  await create();
  await wait("completed");
  await send(second);
  const two = await wait("completed");
  const start = two.entries.find((e) => e.kind === "message" && e.text === "第二轮");
  assert.ok(start);
  writeFileSync(local("a"), "用户插入");
  writeFileSync(local("keep"), "不动");
  await send({ ...second, commandId: "third", text: "第三轮" });
  const three = await wait("completed");
  const changes = await send({ type: "task_changes", taskId });
  assert.ok(changes.type === "task_changes" && changes.changes.length === 4);
  const diff = await send({ type: "task_diff", taskId, path: "a" });
  assert.ok(diff.type === "task_diff" && diff.before === undefined && diff.after === "three");
  writeFileSync(local("b"), "用户更改");
  const command = { ...rewind, entryId: start.entryId };
  const conflict = await send(command);
  assert.ok(conflict.type === "receipt" && conflict.status === "conflict");
  assert.deepEqual(conflict.conflicts?.sort(), ["a", "b"]);
  assert.deepEqual((await conversation()).entries, three.entries);
  assert.equal(readFileSync(local("b"), "utf8"), "用户更改");
  assert.equal(readFileSync(local("c"), "utf8"), "three");
  assert.equal(readFileSync(local("a"), "utf8"), "three");
  const ok = await send({ ...command, commandId: "confirm", overwrite: ["a", "b"] });
  assert.ok(ok.type === "receipt" && ok.status === "done");
  assert.equal(readFileSync(local("a"), "utf8"), "one");
  assert.equal(readFileSync(local("keep"), "utf8"), "不动");
  assert.ok(!existsSync(local("b")) && !existsSync(local("c")));
  await reopen();
  assert.equal((await conversation()).turns.length, 1);
  const hits = await send({ type: "search", text: "第二轮" });
  assert.ok(hits.type === "search" && !hits.hits.length);
  await send({ ...second, commandId: "again", text: "从头看" });
  const final = await wait("completed");
  assert.notEqual(final.task.sessionId, three.task.sessionId);
  const answer = final.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
  assert.ok(
    answer?.kind === "message" &&
      answer.text.includes("已完成前序") &&
      !answer.text.includes("第二轮"),
  );
});

for (const direction of ["finish", "rollback"] as const)
  test(`power loss during multi-turn rewind and ${direction}`, async (t) => {
    const open = Snapshots.open.bind(Snapshots);
    let fail = true;
    t.mock.method(Snapshots, "open", (options: SnapshotOptions) =>
      open({
        ...options,
        afterFile() {
          if (fail) {
            fail = false;
            throw new Error("power loss");
          }
        },
      }),
    );
    const { trust, create, send, wait, conversation, projectDir, reopen } = await fixture(t, {
      turns: [[write("a", "1")], [write("b", "2")]],
    });
    await trust();
    await create();
    await wait("completed");
    await send(second);
    const two = await wait("completed");
    const entryId = two.entries[0]?.entryId;
    assert.ok(entryId);
    const receipt = await send({ ...rewind, entryId });
    assert.ok(receipt.type === "receipt" && receipt.status === "failed");
    await reopen();
    assert.equal((await conversation()).turns.length, 2);
    await assert.rejects(send({ ...second, commandId: "blocked" }), /recovery_pending/);
    const result = await send({ type: "recover", commandId: "recover", projectDir, direction });
    assert.ok(result.type === "receipt" && result.status === "done");
    await reopen();
    const final = await conversation();
    assert.equal(final.turns.length, direction === "finish" ? 0 : 2);
    for (const p of ["a", "b"])
      assert.equal(existsSync(join(projectDir, p)), direction === "rollback");
    await send({ ...second, commandId: "new" });
    await wait("completed");
  });

test("task totals reflect partial undo and a conversation-only rewind leaves files untouched", async (t) => {
  const { trust, create, send, wait, projectDir, conversation } = await fixture(t, {
    turns: [
      [write("a", "a"), write("b", "b")],
      [write("a", "changed"), write("b", "changed")],
    ],
  });
  await trust();
  await create();
  await wait("completed");
  await send(second);
  const two = await wait("completed");
  await send({ type: "undo", taskId, turnId: two.task.turnId, commandId: "undo", paths: ["a"] });
  assert.equal((await conversation()).task.summary?.files, 1);
  const diff = await send({ type: "task_diff", taskId, path: "a" });
  assert.ok(diff.type === "task_diff" && diff.after === "a");
  const start = two.entries[0];
  assert.ok(start);
  const result = await send({ ...rewind, entryId: start.entryId, files: false });
  assert.ok(result.type === "receipt" && result.status === "done");
  assert.equal((await conversation()).entries.length, 0);
  assert.equal(readFileSync(join(projectDir, "b"), "utf8"), "changed");
});
