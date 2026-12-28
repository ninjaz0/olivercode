import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type EngineEvent, Task, Turn } from "@olivercode/contracts";
import { Ledger } from "../../engine/src/ledger.ts";
import { Secrets } from "../../engine/src/secrets.ts";
import { sqlite } from "../../engine/src/store.ts";
import { fixture } from "../../engine/test/fixture.ts";
import { createVaults } from "../src/index.ts";

const scope = {
  taskId: "t",
  turnId: "turn",
  agentId: "test",
  projectDir: process.cwd(),
  service: "短信平台",
  field: "API Key",
  purpose: "确认",
};
const reference = {
  sourceId: randomUUID(),
  vaultId: "a".repeat(26),
  itemId: "b".repeat(26),
  field: "credential",
};
test("读取前后都查卡片，错误可重试、双击互斥、拒绝与过期后迟到的结果清零，来源撤销使引用失效", async (t) => {
  const db = sqlite(":memory:", () => {});
  const ledger = new Ledger(db);
  const source = new AbortController();
  let calls = 0;
  let gate = Promise.withResolvers<Buffer>();
  let signal: AbortSignal | undefined;
  const secrets = new Secrets(ledger, async (_, stop) => {
    calls++;
    signal = stop;
    return { bytes: await gate.promise, invalidated: source.signal };
  });
  t.after(async () => {
    await secrets.close();
    db.close();
  });
  const base = { taskId: scope.taskId, turnId: scope.turnId, state: "running", startedAt: 0 };
  db.transaction(() => {
    ledger.saveProject({ ...ledger.project(scope.projectDir), trusted: true });
    ledger.saveTask(
      Task.parse({
        ...base,
        agentId: scope.agentId,
        projectDir: scope.projectDir,
        workDir: scope.projectDir,
        createdAt: 0,
        updatedAt: 0,
        quota: { kind: "unknown" },
      }),
    );
    ledger.saveTurn({
      turn: Turn.parse({ ...base, skipped: [], undone: false }),
      plan: { text: "请求" },
    });
  });
  function open() {
    const result = secrets.request(scope, new AbortController().signal, () => true);
    const card = ledger.task(scope.taskId).secret;
    assert.ok(card);
    const input = {
      requestId: card.requestId,
      turnId: scope.turnId,
      taskId: scope.taskId,
      reference,
    };
    return { input, result, submit: () => secrets.handlers.submitReference(input) };
  }
  const first = open();
  await assert.rejects(
    secrets.handlers.submitReference({ ...first.input, taskId: "x" }),
    /secret_expired/,
  );
  assert.equal(calls, 0);
  const failed = first.submit();
  await assert.rejects(first.submit(), /secret_busy/);
  assert.equal(calls, 1);
  gate.reject(new Error(randomUUID()));
  await assert.rejects(failed, /^Error: vault_unavailable$/);
  gate = Promise.withResolvers<Buffer>();
  const value = Buffer.from("  test\n");
  gate.resolve(value);
  await first.submit();
  const { file } = await first.result;
  assert.equal(readFileSync(file, "utf8"), "  test\n");
  assert.ok(value.every((x) => !x));
  await assert.rejects(first.submit(), /secret_expired/);
  const second = open();
  gate = Promise.withResolvers<Buffer>();
  const slow = second.submit();
  const cancelled = assert.rejects(second.result, /secret_expired/);
  await secrets.handlers.decline(second.input);
  await cancelled;
  assert.ok(signal?.aborted);
  const third = open();
  const late = Buffer.from(randomUUID());
  gate.resolve(late);
  await assert.rejects(slow, /secret_expired/);
  assert.ok(late.every((x) => !x));
  gate = Promise.withResolvers<Buffer>();
  const withdrawn = Buffer.from(randomUUID());
  gate.resolve(withdrawn);
  await third.submit();
  const held = await third.result;
  source.abort();
  assert.ok(withdrawn.every((x) => !x));
  assert.ok(!existsSync(held.file));
  t.mock.timers.enable({ apis: ["Date"], now: 1000000 });
  const timeout = open();
  gate = Promise.withResolvers<Buffer>();
  const expired = timeout.submit();
  const until = assert.rejects(timeout.result, /secret_expired/);
  t.mock.timers.tick(300001);
  const stale = Buffer.from(randomUUID());
  gate.resolve(stale);
  await assert.rejects(expired, /secret_expired/);
  await until;
  assert.ok(stale.every((x) => !x));
});
test("假 AI 请求密码管家，卡片只交文件位置，数据库、快照、事件、进程记录没有哨兵", async (t) => {
  const marker = randomUUID();
  const bytes = Buffer.from(marker);
  const vaults = createVaults(
    {
      load: async () => ({
        revision: 0,
        sources: [{ kind: "onepassword", name: "工作", sourceId: reference.sourceId, account: "" }],
        saved: [],
      }),
      save: async () => {},
    },
    { onepassword: { probe: async () => {}, items: async () => [], read: async () => bytes } },
  );
  const f = await fixture(
    t,
    {
      mcp: true,
      turns: [
        [
          {
            op: "mcp",
            name: "request_secret",
            args: { service: scope.service, field: scope.field, purpose: scope.purpose },
          },
          { op: "wait", ms: 100 },
        ],
      ],
    },
    1,
    undefined,
    {
      mcp: {
        command: process.execPath,
        script: fileURLToPath(new URL("../../mcp/src/bridge.ts", import.meta.url)),
      },
      resolveSecret: vaults.take,
    },
  );
  t.after(() => vaults.close());
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  await f.trust();
  await f.create();
  const { task } = await f.wait("awaiting_answer");
  assert.ok(task.secret);
  const { taskId, turnId, requestId } = task.secret;
  assert.deepEqual(
    await f.engine.secrets.handlers.submitReference({ taskId, turnId, requestId, reference }),
    { ok: true },
  );
  await f.wait("completed");
  assert.ok(bytes.every((x) => !x));
  assert.ok(!JSON.stringify(events).includes(marker));
  function inspect(path: string) {
    if (statSync(path).isDirectory())
      for (const name of readdirSync(path)) inspect(join(path, name));
    else assert.ok(!readFileSync(path).includes(marker));
  }
  inspect(f.root);
});
