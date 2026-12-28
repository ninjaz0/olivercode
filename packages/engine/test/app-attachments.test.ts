import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Task, Turn } from "@olivercode/contracts";
import { AppTools } from "../src/app-tools.ts";
import { Ledger } from "../src/ledger.ts";
import { sqlite } from "../src/store.ts";
import { temporary } from "./fixture.ts";

test("暂存编号仅供本任务本轮使用，丢弃不删原件，确认期间撤销也不能投递", async (t) => {
  const temp = temporary(t);
  const projectDir = realpathSync.native(join(temp.root, "project"));
  const file = "申请表.md";
  writeFileSync(join(projectDir, file), "example");
  const db = sqlite(":memory:", () => {});
  temp.cleanup.defer(() => db.close());
  const ledger = new Ledger(db);
  const make = (taskId: string) =>
    Task.parse({
      taskId,
      turnId: taskId,
      projectDir,
      workDir: projectDir,
      agentId: "test",
      state: "running",
      createdAt: 1,
      updatedAt: 1,
      quota: { kind: "unknown" },
    });
  const a = make("a"),
    b = make("b");
  db.transaction(() => {
    ledger.saveProject({ ...ledger.project(projectDir), trusted: true });
    for (const task of [a, b]) {
      ledger.saveTask(task);
      ledger.saveTurn({
        turn: Turn.parse({
          taskId: task.taskId,
          turnId: task.turnId,
          state: "running",
          startedAt: 1,
          skipped: [],
          undone: false,
        }),
        plan: { text: "查看" },
      });
    }
  });
  const app = new AppTools(ledger, {
    agentEnabled: () => true,
    trusted: async (dir) => dir,
    request: async () => assert.fail("不得投递"),
    launch: () => assert.fail(),
    forceStop: async () => assert.fail(),
    capacity: () => {},
    wake: () => {},
  });
  const signal = new AbortController().signal;
  const call = (task: Task, name: string, args: Record<string, unknown>) =>
    app.invoke(task, { name, args }, signal, () => true, false);
  const prepare = async () => {
    const result = await call(a, "attachment_prepare_upload", { file });
    assert.ok(
      result &&
        typeof result === "object" &&
        "attachmentId" in result &&
        typeof result.attachmentId === "string",
    );
    return result.attachmentId;
  };
  const id = await prepare();
  assert.equal(await prepare(), id);
  const send = (task: Task, attachmentId: string) =>
    call(task, "send_attachments", {
      taskId: task === a ? "b" : "a",
      text: "核对",
      attachmentIds: [attachmentId],
    });
  await assert.rejects(send(b, id), /已失效/);
  const sending = assert.rejects(send(a, id), /已失效/);
  let card = "";
  await t.waitFor(() => {
    const item = db.all("entries", "a").find((e) => e.kind === "approval");
    assert.ok(item?.kind === "approval");
    card = item.approval.requestId;
  });
  await call(a, "attachment_discard", { attachmentId: id });
  assert.ok(app.approvals.answer("a", card, "once"));
  await sending;
  assert.equal(readFileSync(join(projectDir, file), "utf8"), "example");
  const next = await prepare();
  assert.notEqual(next, id);
  app.finished({ ...a, state: "completed" });
  await assert.rejects(send(a, next), /已失效/);
});
