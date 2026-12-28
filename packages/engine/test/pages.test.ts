import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fixture } from "./fixture.ts";

test("第六版升级后万条记录只读一页，大消息独占一页，跨段跳问句", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  await f.trust();
  await f.create();
  const { task } = await f.wait("completed");
  await f.engine.close();
  const db = new DatabaseSync(join(f.root, "data", "engine.sqlite"));
  db.exec(
    "DROP INDEX parts_by_message;DROP INDEX prompts_by_task; DROP INDEX waiting_by_task;DROP INDEX search_by_task;PRAGMA user_version=6;BEGIN",
  );
  const insert = db.prepare("INSERT INTO records VALUES('entries',?,'t',?)");
  for (let i = 0; i < 10000; i++) {
    const entryId = `e${i}`;
    insert.run(
      entryId,
      JSON.stringify({
        entryId,
        taskId: "t",
        turnId: task.turnId,
        kind: "message",
        role: i % 200 === 0 ? "user" : "assistant",
        at: i,
        text: i === 5001 ? "x".repeat(1024 * 1024) : String(i),
      }),
    );
  }
  db.exec("COMMIT");
  db.close();
  await f.reopen();
  async function page(
    cursor?: string,
    direction?: "around" | "before" | "after" | "previous" | "next",
  ) {
    const r = await f.send({
      type: "conversation",
      taskId: "t",
      page: { limit: 60, cursor, direction },
    });
    assert.ok(r.type === "conversation" && r.page);
    return r;
  }
  const start = performance.now();
  const last = await page();
  const elapsed = performance.now() - start;
  t.diagnostic(
    `10,000 entries, first engine page including validation: ${elapsed.toFixed(2)} ms, ${Buffer.byteLength(JSON.stringify(last))} bytes`,
  );
  assert.ok(elapsed < 1000);
  assert.equal(last.entries.length, 60);
  assert.equal(last.entries[0]?.entryId, "e9940");
  assert.equal(last.page?.firstPrompt, "开始");
  assert.equal((await page("e9940", "before")).entries.at(-1)?.entryId, "e9939");
  const large = await page("e5001", "around");
  assert.equal(large.entries.length, 1);
  assert.equal(large.entries[0]?.entryId, "e5001");
  assert.ok(large.page?.older && large.page.newer);
  assert.equal((await page("e5001", "after")).entries[0]?.entryId, "e5002");
  assert.equal((await page("e5000", "previous")).page?.target, "e4800");
  assert.equal((await page("e5000", "next")).page?.target, "e5200");
  await assert.rejects(page("not-here", "around"), /invalid_cursor/);
});

test("任务查找按字面数中文、反斜杠和标点，不串任务，分片命中定位首条", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "text", text: "中文 C:\\甲. 中文 C:\\甲." }]] });
  await f.trust();
  await f.create();
  const c = await f.wait("completed");
  const answer = c.entries.find((e) => e.kind === "message" && e.role === "assistant");
  for (const text of ["中文", "c:\\甲."]) {
    const r = await f.send({ type: "find", taskId: "t", text });
    assert.deepEqual(r, { type: "find", matches: [{ entryId: answer?.entryId, count: 2 }] });
  }
  assert.deepEqual(await f.send({ type: "find", taskId: "other", text: "中文" }), {
    type: "find",
    matches: [],
  });
});

test("分片搜索实际命中页，跨片短语定位起始片，整段复制不受当前页限制", async (t) => {
  const f = await fixture(t, {
    turns: [
      Array.from({ length: 135 }, (_, i) => ({
        op: "text" as const,
        text: i === 0 ? "第一处" : i === 128 ? "第二处跨" : i === 129 ? "片测试" : "写",
      })),
    ],
  });
  await f.trust();
  await f.create();
  const c = await f.wait("completed");
  const messages = c.entries.filter((e) => e.kind === "message" && e.role === "assistant");
  const early = messages[0],
    late = messages[128];
  assert.ok(early && late);
  assert.deepEqual(await f.send({ type: "find", taskId: "t", text: "处" }), {
    type: "find",
    matches: [
      { entryId: early.entryId, count: 1 },
      { entryId: late.entryId, count: 1 },
    ],
  });
  assert.deepEqual(await f.send({ type: "find", taskId: "t", text: "跨片" }), {
    type: "find",
    matches: [{ entryId: late.entryId, count: 1 }],
  });
  const page = await f.send({
    type: "conversation",
    taskId: "t",
    page: { direction: "around", cursor: late.entryId, limit: 60 },
  });
  assert.ok(page.type === "conversation" && !page.entries.some((e) => e.entryId === early.entryId));
  const reply = await f.send({ type: "reply", taskId: "t", entryId: late.entryId });
  assert.ok(
    reply.type === "reply" &&
      reply.text.startsWith("第一处") &&
      reply.text.includes("第二处跨片测试"),
  );
});
