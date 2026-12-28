import assert from "node:assert/strict";
import { test } from "node:test";
import type { Attachment, Command } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { checkMessage } from "../src/input.ts";
import { fixture } from "./fixture.ts";

const files: Attachment[] = Array.from({ length: 100 }, (_, n) => ({
  type: "file",
  path: String(n),
}));
const extra = { type: "file" as const, path: "extra" };
const text = "🙂".repeat(120000);

test("exact input limits include non-BMP letters and unpadded image bytes", () => {
  const image = {
    type: "image" as const,
    mimeType: "image/png",
    data: Buffer.alloc(10 * 1024 * 1024).toString("base64"),
  };
  const full = Array<Attachment>(8).fill(image);
  checkMessage({ text, attachments: files });
  checkMessage({ text, attachments: full });
  const extraImage = { ...image, data: "YQ==" };
  assert.throws(() => checkMessage({ text: `${text}字` }), /message_too_long/);
  assert.throws(
    () => checkMessage({ attachments: [...files, extraImage] }),
    /too_many_attachments/,
  );
  assert.throws(() => checkMessage({ attachments: [...full, extraImage] }), /images_too_large/);
  assert.throws(
    () => checkMessage({ attachments: [{ ...image, data: `${image.data.slice(0, -2)}A=` }] }),
    /image_too_large/,
  );
});

test("scheduled, seeded and goal requests are rejected before starting or claiming a task", async (t) => {
  let seeds = 0;
  const f = await fixture(t, { turns: [[]] }, 1, undefined, {
    resolveSeed: async () => {
      seeds++;
      return { name: "工具", files: [] };
    },
  });
  await f.trust();
  const create = {
    type: "create",
    commandId: "start",
    taskId: "t",
    projectDir: f.projectDir,
    agentId: "test",
    text: "开始",
  } as const;
  for (const args of [
    { scheduleId: "timer", text: `${text}a` },
    { seedId: "tool", text: `${text}a` },
    { goal: { text: `${text}a` } },
  ])
    await assert.rejects(f.send({ ...create, ...args }), /message_too_long/);
  const data = Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64");
  await assert.rejects(
    f.send({ ...create, attachments: [{ type: "image", mimeType: "image/png", data }] }),
    /image_too_large/,
  );
  await assert.rejects(
    f.send({ ...create, attachments: [...files, extra] }),
    /too_many_attachments/,
  );
  assert.equal(seeds, 0);
  assert.deepEqual(trace(f.agentDir), []);
  assert.deepEqual(await f.send({ type: "tasks" }), { type: "tasks", tasks: [] });
  await f.send({ ...create, text });
  assert.equal((await f.wait("completed")).entries[0]?.kind, "message");
});

test("queue, steering, side, goal and follow-up inputs cannot bypass limits or alter the running turn", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "question" }]] });
  await f.trust();
  await f.create();
  const req = { commandId: "check", taskId: "t", text: `${text}x` };
  const original = await f.wait("awaiting_answer");
  const invalid: Command[] = [
    { ...req, type: "send" },
    { ...req, type: "continue" },
    { ...req, type: "steer" },
    { ...req, type: "enqueue", queueId: "q", when: "now" },
    { ...req, type: "edit_queued", queueId: "q" },
    { ...req, type: "ask_side", newTaskId: "s" },
    { ...req, type: "fork", newTaskId: "b", cursorId: "c" },
    { type: "set_goal", taskId: "t", commandId: "goal", goal: { text: req.text } },
  ];
  for (const request of invalid) await assert.rejects(f.send(request), /message_too_long/);
  await assert.rejects(
    f.send({ ...req, type: "steer", text: "短", attachments: [...files, extra] }),
    /too_many_attachments/,
  );
  assert.deepEqual(await f.conversation(), original);
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
});
