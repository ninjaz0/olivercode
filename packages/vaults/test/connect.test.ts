import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { AddSource, Task, Turn, type VaultSettings } from "@olivercode/contracts";
import { Ledger } from "../../engine/src/ledger.ts";
import { Secrets } from "../../engine/src/secrets.ts";
import { sqlite } from "../../engine/src/store.ts";
import { memoryVault } from "../../setup/src/secrets.ts";
import { connectDriver, createVaults } from "../src/index.ts";

test("Connect 只列元数据，专用账号从卡片按用途授权，撤销和来源移除立即清空临时文件", async (t) => {
  const vaultId = "a".repeat(26),
    itemId = "b".repeat(26),
    token = randomUUID(),
    value = randomUUID();
  let redirect = false,
    reads = 0;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    if (redirect) {
      res.writeHead(302, { location: "/no" }).end();
      return;
    }
    if (req.url === "/v1/vaults") res.end(JSON.stringify([{ name: "工作", id: vaultId }]));
    else if (req.url === `/v1/vaults/${vaultId}/items`)
      res.end(JSON.stringify([{ title: "通知", id: itemId, fields: [{ value }] }]));
    else {
      reads++;
      assert.equal(req.url, `/v1/vaults/${vaultId}/items/${itemId}`);
      res.end(
        JSON.stringify({
          id: itemId,
          title: "通知",
          vault: { id: vaultId },
          fields: [{ id: "credential", value }],
        }),
      );
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const endpoint = server.address();
  assert.ok(endpoint && typeof endpoint === "object");
  let state: VaultSettings = { revision: 0, sources: [], saved: [] };
  const vault = memoryVault();
  const store = createVaults(
    {
      load: async () => state,
      save: async (n) => {
        state = n;
      },
    },
    { connect: connectDriver(vault, () => true) },
  );
  const h = store.handlers;
  const input = {
    name: "工作室",
    kind: "connect",
    address: `http://127.0.0.1:${endpoint.port}`,
    account: "",
    token,
    unattended: true,
  } as const;
  assert.ok(!AddSource.safeParse({ ...input, kind: "onepassword" }).success);
  const { sourceId } = await h.add(input);
  const entries = await h.items({ sourceId });
  const ref = { sourceId, vaultId, itemId, field: "credential" };
  assert.deepEqual(entries, [{ ...ref, title: "通知", vault: "工作" }]);
  assert.equal(reads, 0);
  redirect = true;
  await assert.rejects(h.probe({ sourceId }), /vault_unavailable/);
  redirect = false;
  const db = sqlite(":memory:", () => {}),
    ledger = new Ledger(db);
  let version = "1";
  const secrets = new Secrets(ledger, store.take, {
    ...store,
    target: async () => ({ kind: "schedule", id: "job", version, title: "每日提醒" }),
  });
  t.after(async () => {
    await secrets.close();
    await store.close();
    db.close();
  });
  const scope = {
    taskId: "t",
    turnId: "r",
    projectDir: process.cwd(),
    agentId: "test",
    field: "token",
    purpose: "发送提醒",
    service: "通知",
  };
  const base = { taskId: "t", turnId: "r", state: "running", startedAt: 0 };
  db.transaction(() => {
    ledger.saveProject({ ...ledger.project(scope.projectDir), trusted: true });
    ledger.saveTask(
      Task.parse({
        ...base,
        agentId: scope.agentId,
        scheduleId: "job",
        projectDir: scope.projectDir,
        workDir: scope.projectDir,
        createdAt: 0,
        updatedAt: 0,
        quota: { kind: "unknown" },
      }),
    );
    ledger.saveTurn({
      turn: Turn.parse({ ...base, skipped: [], undone: false }),
      plan: { text: "执行", commandId: "run" },
    });
  });
  const request = (purpose = scope.purpose) =>
    secrets.request({ ...scope, purpose }, new AbortController().signal, () => true);
  const card = async () => {
    await t.waitFor(() => assert.ok(ledger.task("t").secret));
    const entry = ledger.task("t").secret;
    assert.ok(entry);
    return { requestId: entry.requestId, taskId: "t", turnId: "r", reference: ref };
  };
  const first = request();
  const ticket = await card();
  assert.equal(reads, 0);
  const personal = await h.add({ ...input, unattended: false });
  await assert.rejects(
    secrets.handlers.submitReference({
      ...ticket,
      reference: { ...ref, sourceId: personal.sourceId },
      remember: true,
    }),
  );
  assert.equal(state.grants, undefined);
  await secrets.handlers.submitReference({ ...ticket, remember: true });
  const manual = await first;
  assert.equal(readFileSync(manual.file, "utf8"), value);
  const automatic = await request();
  assert.equal(readFileSync(automatic.file, "utf8"), value);
  assert.equal(ledger.task("t").secret, undefined);
  const data = await h.list({});
  const grant = data.grants?.[0];
  assert.ok(grant);
  for (const marker of [token, value])
    assert.ok(!JSON.stringify([state, entries, data, manual, automatic]).includes(marker));
  for (const purpose of ["其他用途", scope.purpose]) {
    if (purpose === scope.purpose) version = "2";
    const waiting = assert.rejects(request(purpose), /secret_expired/);
    await secrets.handlers.decline(await card());
    await waiting;
  }
  await h.revoke({ grantId: grant.grantId });
  assert.ok(!existsSync(automatic.file));
  version = "1";
  const waiting = assert.rejects(request(), /secret_expired/);
  await secrets.handlers.decline(await card());
  await waiting;
  assert.equal(reads, 3);
  await h.remove({ sourceId, revision: state.revision });
  assert.ok(!existsSync(manual.file));
  assert.equal((await vault({ action: "get", name: `connect/${sourceId}` })).value, undefined);
});
