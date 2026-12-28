import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Request } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const messages = [
  { role: "user", text: "整理旧发票。先核对。", at: 120 },
  { role: "assistant", text: "发现重复项", at: 125 },
  { role: "user", text: "按月份分组", at: 132 },
  { role: "assistant", text: "已完成", at: 140 },
] as const;
test("internal history imports are atomic, searchable and dormant across duplicate writes and restart", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  const input = { agentId: "test", sourceId: "source", projectDir: f.projectDir, messages };
  assert.equal(Request.safeParse({ type: "importConversation", ...input }).success, false);
  const save = f.engine.importConversation;
  assert.deepEqual((await Promise.all([save(input), save(input)])).sort(), [
    "duplicate",
    "imported",
  ]);
  await f.reopen();
  assert.equal(await f.engine.importConversation(input), "duplicate");
  const result = await f.send({ type: "tasks" });
  assert.ok(result.type === "tasks" && result.tasks.length === 1);
  const task = result.tasks[0];
  assert.ok(task);
  const { taskId } = task;
  assert.equal(task.title, "整理旧发票");
  assert.equal(task.state, "completed");
  assert.equal(task.sessionId, undefined);
  assert.equal(task.permission, "ask");
  assert.equal(task.createdAt, 120);
  assert.equal(task.updatedAt, 140);
  const saved = await f.conversation(taskId);
  assert.deepEqual(
    saved.entries.map((e) => (e.kind === "message" ? { role: e.role, text: e.text, at: e.at } : e)),
    messages,
  );
  assert.equal(saved.turns.length, 2);
  assert.ok(
    saved.turns.every((r) => r.state === "completed" && !r.sessionId && !r.before && !r.after),
  );
  const found = await f.send({ type: "search", text: "重复" });
  assert.ok(found.type === "search" && found.hits[0]?.taskId === taskId);
  const project = await f.send({ type: "project", projectDir: f.projectDir });
  assert.ok(project.type === "project" && !project.trusted);
  const next = { type: "send" as const, taskId, text: "下一步", commandId: "next" };
  await assert.rejects(f.send(next), /untrusted_project/);
  assert.deepEqual(trace(f.agentDir), []);
  await f.trust();
  await f.send(next);
  const completed = await f.wait("completed", taskId);
  const echo = completed.entries.at(-1);
  assert.ok(echo?.kind === "message" && echo.role === "assistant");
  for (const expected of ["历史记录", ...messages.map((m) => m.text), "下一步"])
    assert.ok(echo.text.includes(expected));
  assert.equal(trace(f.agentDir).filter((l) => l.startsWith("new ")).length, 1);
  assert.ok(!trace(f.agentDir).some((l) => l.startsWith("resume ")));
  await f.send({ type: "delete", taskId, commandId: "delete" });
  assert.equal(await f.engine.importConversation(input), "duplicate");
});

test("offline folders need no adapter or disk writes to import, and invalid history leaves no partial task", async (t) => {
  const f = await fixture(t, { turns: [] });
  const projectDir = join(f.root, "offline");
  const input = { agentId: "offline", sourceId: "old", projectDir, messages };
  await assert.rejects(
    f.engine.importConversation({
      ...input,
      messages: [...messages, { at: -1, text: "bad", role: "assistant" }],
    }),
  );
  const before = await f.send({ type: "tasks" });
  assert.ok(before.type === "tasks" && !before.tasks.length);
  assert.equal(await f.engine.importConversation(input), "imported");
  await f.reopen();
  const tasks = await f.send({ type: "tasks" });
  assert.ok(tasks.type === "tasks" && tasks.tasks.length === 1 && tasks.tasks[0]?.folderMissing);
  const project = await f.send({ type: "project", projectDir });
  assert.ok(project.type === "project" && project.missing && !project.trusted);
  assert.ok(!existsSync(projectDir));
  mkdirSync(projectDir);
  await f.trust(projectDir);
  assert.equal((await f.conversation(tasks.tasks[0].taskId)).task.folderMissing, false);
  assert.deepEqual(trace(f.agentDir), []);
});

test("导入长对话重开后带上最早要求和装得下的最近对话，只在第一条续问重建上下文", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }], [{ op: "echo" }]] });
  // Six rounds fit in the default 12 000 characters of history, twelve do not.
  const long = "长".repeat(1000);
  const rows = Array.from({ length: 12 }, (_, i) => [
    { role: "user" as const, text: `要求[${i}]`, at: 2 * i + 1 },
    { role: "assistant" as const, text: `回复[${i}]${long}`, at: 2 * i + 2 },
  ]).flat();
  await f.engine.importConversation({
    projectDir: f.projectDir,
    agentId: "test",
    sourceId: "many",
    messages: rows,
  });
  await f.trust();
  await f.reopen();
  const result = await f.send({ type: "tasks" });
  assert.ok(result.type === "tasks" && result.tasks[0]);
  const { taskId } = result.tasks[0];
  const send = async (text: string) => {
    await f.send({ type: "send", commandId: crypto.randomUUID(), text, taskId });
    const answer = (await f.wait("completed", taskId)).entries.at(-1);
    assert.ok(answer?.kind === "message" && answer.role === "assistant");
    return answer.text;
  };
  const answer = await send("接着核对");
  for (const text of ["要求[0]", "要求[7]", "回复[11]", "接着核对"])
    assert.ok(answer.includes(text));
  assert.ok(!answer.includes("回复[0]"));
  assert.equal(await send("再来一次"), "再来一次");
});
