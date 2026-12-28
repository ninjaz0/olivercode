import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { type BalanceRecord, serviceAddress } from "@olivercode/contracts";
import { memoryVault } from "../../setup/src/secrets.ts";
import { balances, createBalances, recentBalances } from "../src/balances.ts";

const src: BalanceRecord = { sourceId: randomUUID(), name: "工作室", kind: "http", enabled: true };
const example = {
  version: 1,
  accounts: [
    {
      provider: "a",
      accountId: "private@example.org",
      updatedAt: 10,
      windows: [{ label: "一周", usedPercent: 81 }],
    },
  ],
};
test("以供应商、账号和窗口去重，跨主机取新值，缺少标识时不猜", () => {
  const a = balances(src, example);
  const b = balances(
    { ...src, sourceId: randomUUID(), kind: "cliproxy" },
    {
      files: [
        {
          type: "a",
          account_id: "private@example.org",
          updatedAt: 15,
          limits: [
            { label: "一周", remainingPercent: 14 },
            { label: "五小时", remainingPercent: 81 },
          ],
        },
      ],
    },
  );
  assert.deepEqual(recentBalances([...b, ...a]), b);
  assert.equal(b[0]?.percent, 14);
  assert.ok(!JSON.stringify(a).includes("private"));
  const other = balances(src, { accounts: [{ remaining: 2 }, { remaining: 3 }] });
  assert.equal(recentBalances(other).length, 2);
  assert.ok(other.every((r) => r.uncertain));
  assert.equal(
    balances(
      { ...src, kind: "official", agentId: "codex" },
      { pools: [{ meters: [{ label: "一周", usedPercent: 70 }] }] },
    )[0]?.percent,
    30,
  );
  assert.equal(
    balances({ ...src, kind: "openrouter" }, { data: { limit_remaining: 0 } })[0]?.remaining,
    0,
  );
  assert.throws(() => balances(src, { version: 2, remaining: 2 }));
  assert.throws(() => balances({ ...src, kind: "cliproxy" }, { files: [{ name: "unknown" }] }));
  for (const url of [
    "https://a:b@localhost",
    "https://example.org/?token=bad",
    "http://example.org",
  ])
    assert.ok(!serviceAddress.safeParse(url).success);
  assert.ok(serviceAddress.safeParse("http://192.168.1.8:3000").success);
});

test("本机中转自动读取，凭据不进入配置、错误和列表，不跟随跳转或用旧凭据访问新地址", async (t) => {
  let redirect = false,
    hits = 0;
  const server = createServer((req, res) => {
    hits++;
    assert.equal(req.url, "/api/user/self");
    assert.equal(req.headers.authorization, "Bearer local-fixture");
    assert.equal(req.headers["new-api-user"], "22");
    if (redirect) res.writeHead(302, { Location: "/different" }).end();
    else res.end(JSON.stringify({ success: true, data: { id: 22, quota: 400 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const info = server.address();
  assert.ok(info && typeof info === "object");
  const address = `http://127.0.0.1:${info.port}`;
  let stored: BalanceRecord[] = [];
  const vault = memoryVault();
  const api = createBalances({
    initial: stored,
    save: async (data) => {
      stored = data;
    },
    vault,
    official: async () => assert.fail(),
    allowNetwork: () => true,
  });
  t.after(() => api.close());
  const h = api.handlers;
  const draft = { address, name: "工作室", kind: "newapi", userId: "22", enabled: true } as const;
  const key = await h.save({ draft, value: "local-fixture" });
  await t.waitFor(async () => assert.equal((await h.list({})).rows[0]?.remaining, 400));
  assert.ok(!JSON.stringify([stored, await h.list({})]).includes("local-fixture"));
  await assert.rejects(h.save({ ...key, draft: { ...draft, address: `${address}/different` } }), {
    code: "quota_auth",
  });
  redirect = true;
  await h.refresh(key);
  assert.equal(hits, 2);
  assert.equal((await h.list({})).sources[0]?.error, "quota_failed");
  const name = `quota/${stored[0]?.secret}`;
  await h.remove(key);
  assert.equal((await vault({ action: "get", name })).value, undefined);
});

test("停用后迟到的结果失效，再打开也不回显服务端返回的凭据", async () => {
  const late = Promise.withResolvers<unknown>();
  const api = createBalances({
    initial: [{ ...src, address: "https://example.org" }],
    save: async () => {},
    vault: memoryVault(),
    allowNetwork: () => true,
    official: async () => assert.fail(),
    read: async (_, token) =>
      token ? { windows: [{ label: token, remaining: 1 }] } : late.promise,
  });
  const h = api.handlers,
    key = { sourceId: src.sourceId };
  const pending = h.refresh(key);
  await h.enable({ ...key, enabled: false });
  late.resolve(example);
  await pending;
  assert.equal((await h.list({})).rows.length, 0);
  await h.save({
    draft: { kind: "http", name: src.name, address: "https://example.org", enabled: true },
    value: "test-marker",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!JSON.stringify(await h.list({})).includes("test-marker"));
  assert.equal((await h.list({})).sources.at(-1)?.error, "quota_format");
  await api.close();
});
