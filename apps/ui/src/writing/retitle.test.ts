/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { NativeEnginePort } from "@olivercode/contracts";
import { command, inverse } from "../app/commands.ts";
import { query } from "../app/workflows.ts";
import { MockEngine } from "../mock/engine.ts";
import { retitle } from "./retitle.ts";
import { w } from "./text.ts";

test("批量起标题只读首条要求，按项目请求；手改优先，其他结果可撤销", async () => {
  const engine: NativeEnginePort = new MockEngine("", false, true);
  const tasks = await Promise.all(
    ["form", "done"].map(
      async (taskId) => await query(engine, { type: "conversation", taskId, page: { limit: 1 } }),
    ),
  );
  const request = engine.request.bind(engine);
  const calls: string[] = [];
  engine.request = async (q) => {
    if (q.type !== "generate_text") return request(q);
    const row = tasks[calls.length];
    assert.ok(row);
    assert.equal(q.projectDir, row.task.projectDir);
    assert.equal(q.input, row.page?.firstPrompt?.trim() || row.task.title);
    calls.push(q.requestId);
    if (calls.length === 1)
      await command(engine, { type: "rename", taskId: "form", title: "手写的标题" });
    return { type: q.type, requestId: q.requestId, source: "model", text: "更新首页表单" };
  };
  const result = await retitle(
    engine,
    tasks.map((t) => t.task),
  );
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0], calls[1]);
  assert.deepEqual(
    result.done.map((t) => t.taskId),
    ["done"],
  );
  assert.ok(result.error);
  const title = async (taskId: string) =>
    (await query(engine, { type: "conversation", taskId })).task.title;
  assert.equal(await title("form"), "手写的标题");
  assert.equal(await title("done"), "更新首页表单");
  const row = result.done[0];
  assert.ok(row);
  await inverse(engine, row, { type: "rename", taskId: "done", title: row.title });
  assert.equal(await title("done"), row.title);
});

test("重复点击、上限和未返回模型结果均保留原标题", async () => {
  const engine: NativeEnginePort = new MockEngine("", false, true);
  const { task } = await query(engine, { type: "conversation", taskId: "done" });
  const request = engine.request.bind(engine);
  let calls = 0;
  engine.request = async (q) => {
    if (q.type !== "generate_text") return request(q);
    calls++;
    return {
      type: q.type,
      requestId: q.requestId,
      source: "local",
      reason: "text_limit",
      text: "本地回退",
    };
  };
  const [first, second] = await Promise.all([retitle(engine, [task]), retitle(engine, [task])]);
  assert.equal(first.error, w.errors.text_limit);
  assert.equal(second.error, w.pending);
  assert.equal(calls, 1);
  assert.equal(
    (await query(engine, { type: "conversation", taskId: "done" })).task.title,
    task.title,
  );
});
