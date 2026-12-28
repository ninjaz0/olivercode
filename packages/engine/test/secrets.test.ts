import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Task, Turn } from "@olivercode/contracts";
import { Ledger } from "../src/ledger.ts";
import { Secrets } from "../src/secrets.ts";
import { sqlite } from "../src/store.ts";

test("一次性引用绑定任务、轮次、项目、AI、服务、用途与字段，消费并发互斥，撤销后清零", async (t) => {
  const db = sqlite(":memory:", () => {});
  const ledger = new Ledger(db);
  const vault = new Secrets(ledger);
  t.after(async () => {
    await vault.close();
    db.close();
  });
  const projectDir = process.cwd();
  const base = { taskId: "id", turnId: "turn", state: "running", startedAt: 0 };
  const task = Task.parse({
    ...base,
    projectDir,
    workDir: projectDir,
    createdAt: 0,
    updatedAt: 0,
    quota: { kind: "unknown" },
    agentId: "test",
  });
  db.transaction(() => {
    ledger.saveProject({ ...ledger.project(projectDir), trusted: true });
    ledger.saveTask(task);
    ledger.saveTurn({
      turn: Turn.parse({ ...base, skipped: [], undone: false }),
      plan: { text: "请求" },
    });
  });
  const scope = {
    taskId: "id",
    turnId: "turn",
    projectDir,
    agentId: "test",
    service: "短信",
    field: "Key",
    purpose: "确认",
  };
  async function fill() {
    const response = vault.request(scope, new AbortController().signal, () => true);
    const { secret } = ledger.task("id");
    assert.ok(secret);
    const input = {
      taskId: "id",
      turnId: "turn",
      requestId: secret.requestId,
      value: randomUUID(),
    };
    await vault.handlers.submit(input);
    assert.equal(input.value, "");
    return (await response).ref;
  }
  const ref = await fill();
  for (const field of Object.keys(scope))
    await assert.rejects(
      vault.consume({ ...scope, [field]: "wrong" }, ref, async () => assert.fail()),
      /secret_expired/,
    );
  const gate = Promise.withResolvers<void>();
  let bytes: Uint8Array | undefined;
  const first = vault.consume(scope, ref, async (data) => {
    bytes = data;
    await gate.promise;
  });
  assert.ok(bytes?.some((v) => v !== 0));
  await assert.rejects(
    vault.consume(scope, ref, async () => assert.fail()),
    /secret_expired/,
  );
  vault.revoke("id");
  assert.ok(bytes?.every((v) => v === 0));
  gate.resolve();
  await first;
  const failed = await fill();
  await assert.rejects(
    vault.consume(scope, failed, async (data) => {
      throw new Error(Buffer.from(data).toString());
    }),
    /^Error: secret_failed$/,
  );
  await assert.rejects(
    vault.consume(scope, failed, async () => assert.fail()),
    /secret_expired/,
  );
  const cancel = new AbortController();
  const waiting = vault.request(scope, cancel.signal, () => true);
  cancel.abort();
  await assert.rejects(waiting, /secret_expired/);
  assert.equal(ledger.task("id").secret, undefined);
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const deadline = vault.request(scope, new AbortController().signal, () => true);
  const card = ledger.task("id").secret;
  assert.ok(card);
  t.mock.timers.tick(300000);
  const late = { taskId: "id", turnId: "turn", requestId: card.requestId, value: "unused" };
  await assert.rejects(vault.handlers.submit(late), /secret_expired/);
  await assert.rejects(deadline, /secret_expired/);
  assert.equal(late.value, "");
  assert.equal(ledger.task("id").secret, undefined);
  const old = await fill();
  t.mock.timers.tick(60000);
  await assert.rejects(
    vault.consume(scope, old, async () => assert.fail()),
    /secret_expired/,
  );
});

test("历史只取当前任务、清空之后的消息，忽略思考和整轮或部分撤回，分页限长", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const ledger = new Ledger(db);
  db.transaction(() => {
    for (const turnId of ["current", "undo", "partial", "other"]) {
      const taskId = turnId === "other" ? "another" : "t";
      ledger.saveTurn({
        turn: Turn.parse({
          taskId,
          turnId,
          state: "completed",
          startedAt: 0,
          skipped: [],
          undone: turnId === "undo",
          undonePaths: turnId === "partial" ? ["a"] : [],
        }),
        plan: { text: "不可见" },
      });
      const base = { taskId, turnId, at: 0 };
      ledger.saveEntry({ ...base, entryId: turnId, kind: "message", role: "user", text: "不可见" });
      if (turnId !== "current") continue;
      ledger.saveEntry({ ...base, entryId: "clear", kind: "divider", divider: "context_cleared" });
      ledger.saveEntry({
        ...base,
        entryId: "think",
        kind: "message",
        role: "thought",
        text: "不可见",
      });
      for (let i = 0; i < 10; i++)
        ledger.saveEntry({
          ...base,
          entryId: String(i),
          kind: "message",
          role: "assistant",
          text: String(i).repeat(650),
        });
    }
  });
  const page = db.history("t", 0);
  assert.equal(page.length, 8);
  assert.deepEqual(page[0], { role: "assistant", text: "9".repeat(600) });
  assert.deepEqual(
    db.history("t", 8).map((row) => row.text),
    ["1".repeat(600), "0".repeat(600)],
  );
});
