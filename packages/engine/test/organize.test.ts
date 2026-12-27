import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Task } from "@olivercode/contracts";
import { waitFor } from "../../testing-agent/test/wait.ts";
import { sqlite } from "../src/store.ts";
import { fixture, temporary } from "./fixture.ts";

test("v3 migration rebuilds a searchable Chinese history including old entries, without attachments", (t) => {
  const path = join(temporary(t).root, "engine.sqlite");
  const db = sqlite(path, () => {});
  const identity = { taskId: "t", turnId: "u" };
  db.transaction(() => {
    db.put(
      "tasks",
      "t",
      Task.parse({
        ...identity,
        agentId: "a",
        title: "图片处理",
        state: "completed",
        workDir: "p",
        projectDir: "p",
        createdAt: 1,
        updatedAt: 2,
        quota: { kind: "unknown" },
      }),
    );
    for (let n = 0; n < 10000; n++)
      db.put(
        "entries",
        String(n),
        {
          ...identity,
          kind: "message",
          entryId: String(n),
          at: n,
          role: "assistant",
          text: n === 1 ? "保存附加说明" : "这里是聊天里的中文内容。".repeat(8),
        },
        "t",
      );
  });
  db.close();
  const raw = new DatabaseSync(path);
  raw.exec(
    "UPDATE records SET body=json_remove(body,'$.box','$.permission') WHERE bucket='tasks'; DROP TABLE search_text; PRAGMA user_version=3",
  );
  raw.close();
  const next = sqlite(path, () => {});
  try {
    assert.equal(next.get("tasks", "t")?.permission, "ask");
    const start = performance.now();
    const hits = next.search("附加", 50);
    const ms = performance.now() - start;
    t.diagnostic(`搜索一万条中文记录 ${ms.toFixed(1)} ms`);
    assert.ok(ms < 100);
    assert.deepEqual(hits, [
      { taskId: "t", entryId: "1", at: 1, title: "图片处理", snippet: "保存附加说明" },
    ]);
    assert.equal(next.search("片处", 10).length, 1);
    next.transaction(() => next.deleteTask("t"));
    assert.deepEqual(next.search("附加", 10), []);
  } finally {
    next.close();
  }
});

test("list facts, folder actions, group lifetime, inbox wake, archive and revoked trust survive restart", async (t) => {
  const { trust, create, projectDir, wait, send, conversation, reopen } = await fixture(t, {
    turns: [
      [{ op: "plan" }, { op: "permission" }, { op: "write", name: "项目.md", text: "你好\n" }],
    ],
  });
  await trust();
  await send({
    type: "save_project",
    commandId: "p",
    projectDir,
    pinned: true,
    actions: [{ actionId: "a", name: "运行", command: "unused", openPreview: true }],
  });
  await send({ type: "save_group", commandId: "g", groupId: "g", name: "工作" });
  await create();
  const first = await wait("awaiting_approval");
  assert.equal(first.task.pending, "允许写文件？");
  assert.equal(first.task.progress?.label, "核对文件");
  const req = first.entries.find((e) => e.kind === "approval");
  assert.ok(req?.kind === "approval");
  await create("q");
  assert.equal((await conversation("q")).task.waitingFor, "t");
  await send({ type: "stop", commandId: "s", taskId: "q" });
  await send({
    type: "approve",
    taskId: "t",
    commandId: "ok",
    requestId: req.approval.requestId,
    optionId: "allow:1",
  });
  const done = await wait("completed");
  assert.equal(done.task.pending, undefined);
  assert.equal(done.task.startedAt, done.turns[0]?.startedAt);
  assert.equal(done.task.endedAt, done.turns[0]?.endedAt);
  assert.deepEqual(done.task.summary, { files: 1, additions: 1, deletions: 0 });
  await send({ type: "set_group", taskId: "t", groupId: "g", commandId: "sg" });
  await send({
    type: "set_box",
    taskId: "t",
    box: "snoozed",
    wakeAt: Date.now() + 20,
    commandId: "later",
  });
  await waitFor(t, async () => assert.equal((await conversation()).task.box, "active"));
  await send({ type: "set_box", taskId: "t", box: "settled", commandId: "st" });
  await reopen();
  assert.equal((await conversation()).task.box, "settled");
  const projects = await send({ type: "projects" }),
    groups = await send({ type: "groups" });
  assert.ok(
    projects.type === "projects" &&
      projects.projects[0]?.pinned &&
      projects.projects[0]?.actions.length === 1 &&
      projects.projects[0].lastUsedAt,
  );
  assert.ok(groups.type === "groups" && groups.groups[0]?.name === "工作");
  await send({ type: "delete_group", groupId: "g", commandId: "d" });
  assert.equal((await conversation()).task.groupId, undefined);
  await send({ type: "set_box", taskId: "t", box: "archived", commandId: "ar" });
  await assert.rejects(
    send({ type: "send", taskId: "t", text: "忽略", commandId: "ignored" }),
    /archived/,
  );
  await send({ type: "set_box", taskId: "t", box: "active", commandId: "active" });
  await send({ type: "untrust", projectDir, commandId: "ut" });
  await assert.rejects(create("blocked"), /untrusted_project/);
});

test("search can cross Chinese ACP chunk boundaries without combining separate turns", async (t) => {
  const { trust, create, send, wait, reopen } = await fixture(t, {
    turns: [
      [
        { op: "text", text: "完成检" },
        { op: "text", text: "查了" },
      ],
      [{ op: "text", text: "第二次" }],
    ],
  });
  await trust();
  await create();
  const first = await wait("completed");
  await send({ type: "send", taskId: "t", commandId: "s", text: "接着做" });
  await wait("completed");
  await reopen();
  const hits = await send({ type: "search", text: "检查" });
  assert.ok(hits.type === "search" && hits.hits.length === 1);
  assert.equal(
    hits.hits[0]?.entryId,
    first.entries.find((e) => e.kind === "message" && e.role === "assistant")?.entryId,
  );
  assert.equal(hits.hits[0]?.snippet, "完成检查了");
  const separate = await send({ type: "search", text: "了第" });
  assert.ok(separate.type === "search" && separate.hits.length === 0);
});
