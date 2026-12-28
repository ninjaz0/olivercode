import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./fixture.ts";

const history = { type: "prompt_history" } as const;
test("history pages preserve repeated originals, exclude generated turns and cloned entries, and never expose the wrapper of a side question", async (t) => {
  const f = await fixture(t, {
    turns: [[], [], [], [], []],
    planTurn: [{ op: "markdown", text: "自动计划" }],
    readTurn: [{ op: "text", text: "好" }],
  });
  const empty = await f.send(history);
  assert.ok(empty.type === "prompt_history" && !empty.items.length);
  await f.trust();
  await f.send({
    type: "create",
    mode: "plan",
    taskId: "t",
    commandId: "make",
    projectDir: f.projectDir,
    agentId: "test",
    text: "重复",
  });
  const plan = await f.wait("completed");
  assert.ok(plan.task.planReady);
  await f.send({ type: "accept_plan", taskId: "t", commandId: "ok", entryId: plan.task.planReady });
  await f.wait("completed");
  await f.send({
    type: "set_goal",
    taskId: "t",
    commandId: "goal",
    goal: { text: "只供目标", maxRounds: 1 },
  });
  await f.wait("completed");
  await f.send({ type: "send", taskId: "t", commandId: "again", text: "重复" });
  await f.wait("completed");
  await f.send({
    type: "ask_side",
    taskId: "t",
    newTaskId: "s",
    commandId: "side",
    text: "我的问题",
    quote: "不能混进来",
  });
  await f.wait("completed", "s");
  await f.send({ type: "branch", taskId: "t", newTaskId: "b", commandId: "branch" });
  await f.reopen();
  const page = await f.send({ ...history, limit: 2 });
  assert.ok(page.type === "prompt_history" && page.nextBeforeEntryId);
  assert.deepEqual(
    page.items.map((m) => m.text),
    ["我的问题", "重复"],
  );
  const page2 = await f.send({ ...history, beforeEntryId: page.nextBeforeEntryId, limit: 2 });
  assert.ok(page2.type === "prompt_history" && !page2.nextBeforeEntryId);
  assert.deepEqual(
    page2.items.map((m) => m.text),
    ["重复"],
  );
  assert.notEqual(page2.items[0]?.entryId, page.items[1]?.entryId);
  const local = await f.send({ ...history, taskId: "t" });
  assert.ok(local.type === "prompt_history" && local.items.length === 2);
  await f.send({ type: "delete", taskId: "t", commandId: "delete" });
  const gone = await f.send(history);
  assert.ok(gone.type === "prompt_history" && !gone.items.length);
});

test("only reusable images and existing relative files are recalled, and files disappear on revoked trust", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  const image = { type: "image", mimeType: "image/png", data: "AQ==" } as const;
  const file = { type: "file", path: "ok.txt" } as const;
  for (const path of [file.path, "missing"]) writeFileSync(join(f.projectDir, path), "test");
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "send",
    projectDir: f.projectDir,
    agentId: "test",
    text: "原始",
    attachments: [
      file,
      image,
      { type: "file", path: "missing" },
      { type: "file", path: join(f.projectDir, file.path) },
    ],
  });
  await f.wait("completed");
  rmSync(join(f.projectDir, "missing"));
  const active = await f.send(history);
  assert.ok(active.type === "prompt_history");
  assert.deepEqual(active.items[0]?.attachments, [file, image]);
  assert.equal(active.items[0]?.unavailable, 2);
  await f.send({ type: "untrust", projectDir: f.projectDir, commandId: "revoke" });
  const revoked = await f.send(history);
  assert.ok(revoked.type === "prompt_history");
  assert.deepEqual(revoked.items[0]?.attachments, [image]);
  assert.equal(revoked.items[0]?.unavailable, 3);
});
