import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

for (const answerFiles of [false, true])
  test(`回答附件逐问授权 ${answerFiles}`, async (t) => {
    const f = await fixture(t, { answerFiles, turns: [[{ op: "question" }]] });
    await f.trust();
    await f.create();
    const entry = (await f.wait("awaiting_answer")).entries.find((e) => e.kind === "question");
    assert.ok(entry?.kind === "question");
    const cmd = {
      type: "answer",
      taskId: "t",
      commandId: "a",
      requestId: entry.question.requestId,
      answer: { name: "文档" },
      attachments: [
        { type: "file" as const, path: "说明.txt" },
        { type: "image" as const, mimeType: "image/png", data: "YQ==" },
      ],
    } as const;
    if (!answerFiles) {
      await assert.rejects(
        f.send({ ...cmd, attachments: [...cmd.attachments] }),
        /unsupported_file/,
      );
      assert.equal((await f.conversation()).task.state, "awaiting_answer");
      return;
    }
    assert.deepEqual(entry.question.accepts, { files: true, images: true });
    await f.send({ ...cmd, attachments: [...cmd.attachments] });
    await f.wait("completed");
    const result = trace(f.agentDir).find((line) => line.startsWith("answer ")) ?? "";
    assert.match(result, /olivercode\/attachments/);
    assert.match(result, /resource_link/);
    assert.match(result, /image\/png/);
  });

test("回答草稿按条目隔离，拒绝后删除图片，退回后不接受旧窗口迟到的保存", async (t) => {
  const f = await fixture(t, {
    answerFiles: true,
    turns: [[{ op: "question" }, { op: "question" }]],
  });
  await f.trust();
  await f.create();
  const one = await f.wait("awaiting_answer");
  const first = one.entries.find((e) => e.kind === "question");
  assert.ok(first);
  const user = one.entries.find((e) => e.kind === "message" && e.role === "user");
  assert.ok(user);
  const slot = { type: "draft", taskId: "t", key: `answer/${first.entryId}` } as const;
  const image = { id: "im", data: "YQ==" };
  const write = {
    revision: 0,
    images: [image],
    body: {
      kind: "composer" as const,
      settings: {},
      stack: [],
      text: "",
      direction: "none" as const,
      start: 0,
      end: 0,
      scroll: 0,
      parts: [{ id: "im", label: "证明", mimeType: "image/png" }],
    },
  };
  await f.send({ ...slot, write });
  const saved = await f.send(slot);
  assert.ok(saved.type === "draft" && saved.images?.[0]?.data === image.data);
  await assert.rejects(f.send({ ...slot, key: "answer/other", write }), /stale_request/);
  await f.send({
    type: "answer",
    taskId: "t",
    commandId: "a1",
    requestId: first.question.requestId,
    answer: { name: "说明" },
  });
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation()).entries.some(
          (e) =>
            e.kind === "question" && e.question.status === "pending" && e.entryId !== first.entryId,
        ),
      ),
    { timeout: 10000 },
  );
  const second = (await f.conversation()).entries.find(
    (e) => e.kind === "question" && e.question.status === "pending",
  );
  assert.ok(second?.kind === "question");
  const next = { ...slot, key: `answer/${second.entryId}` };
  for (const item of [slot, next])
    assert.deepEqual(await f.send(item), { type: "draft", revision: 0 });
  await f.send({ ...next, write });
  await f.send({
    type: "answer",
    taskId: "t",
    commandId: "a2",
    requestId: second.question.requestId,
    answer: null,
  });
  await f.wait("stopped");
  await f.send({
    type: "rewind",
    taskId: "t",
    commandId: "back",
    files: false,
    entryId: user.entryId,
  });
  await f.reopen();
  assert.deepEqual(await readdir(join(f.root, "data", "draft-images")), []);
  await assert.rejects(f.send({ ...next, write }), /stale_request/);
  assert.deepEqual(await f.send(next), { type: "draft", revision: 0 });
});
