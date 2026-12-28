import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  SecretReference,
  type SecretSource,
  SourceConfig,
  type VaultSettings,
  VaultsApi,
} from "@olivercode/contracts";
import { createVaults, type Driver } from "../src/index.ts";
import { onePassword } from "../src/onepassword.ts";

const config = { kind: "onepassword", account: "team", name: "工作" } as const;
const source: SecretSource = { ...config, sourceId: randomUUID() };
const vaultId = "v".repeat(26);
const ref = SecretReference.parse({
  sourceId: source.sourceId,
  vaultId,
  itemId: "a".repeat(26),
  field: "credential",
});

test("接口没有读取方法，拒绝登录凭据、路径和非字段引用", () => {
  assert.equal(Object.hasOwn(VaultsApi.methods, "read"), false);
  for (const extra of [
    { value: "hidden" },
    { path: "op" },
    { account: "--debug" },
    { account: "ops_not-an-account" },
  ])
    assert.equal(SourceConfig.safeParse({ ...config, ...extra }).success, false);
  for (const field of ["password?attribute=otp", "t\nest", "a/b/c", "op://foo", "--/a?"])
    assert.equal(SecretReference.safeParse({ ...ref, field }).success, false);
});

test("假 op 只收必要环境和编号，锁定后重试、只列名称、保留空白，出错和退出不带回输出", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-vault-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secret = `   ${randomUUID()}\r\n `;
  const fake = join(root, "fake op.cjs");
  await writeFile(
    fake,
    `
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const secret = ${JSON.stringify(secret)};
    const env = process.env;
    if (env.OP_ACCOUNT !== "team" || env.OP_CACHE !== "false" ||
        env.OP_CONNECT_TOKEN || env.OP_SERVICE_ACCOUNT_TOKEN || env.OP_SESSION_team ||
        env.SAMPLE_SECRET || args.join(" ").includes(secret.trim())) process.exit(2);
    const mode = fs.readFileSync("mode","utf8");
    if (mode === "locked") { process.stderr.write(secret); process.stdout.write(secret); process.exitCode = 1; }
    else if (mode === "malformed") process.stdout.write(secret);
    else if (mode === "wait") { fs.writeFileSync("ready", ""); setTimeout(() => {}, 30000); }
    else if (args.join(" ") === "vault list --format=json") process.stdout.write("[]");
    else if (args.join(" ") === "item list --format=json") process.stdout.write(JSON.stringify(
      ["a","b"].map(x => ({id:x.repeat(26), title:"测试站", category:"API_CREDENTIAL",
      vault:{id:"v".repeat(26),name:"开发"},additional_information:secret,notesPlain:secret}))));
    else if (args.join(" ") === "read --no-newline op://${vaultId}/${ref.itemId}/credential") process.stdout.write(secret);
    else process.exit(3);
  `,
  );
  const params = {
    cwd: root,
    locate: async () => ({ command: process.execPath, args: [fake], path: "" }),
    env: {
      HOME: root,
      SystemRoot: process.env.SystemRoot,
      OP_CONNECT_TOKEN: secret,
      OP_SERVICE_ACCOUNT_TOKEN: secret,
      OP_SESSION_team: secret,
      SAMPLE_SECRET: secret,
    },
  };
  const cli = onePassword(params);
  const mode = (v: string) => writeFile(join(root, "mode"), v);
  const control = new AbortController();
  await mode("locked");
  await assert.rejects(cli.read(source, ref, control.signal), /^Error: vault_unavailable$/);
  await mode("malformed");
  await assert.rejects(cli.items(source, control.signal), /^Error: vault_unavailable$/);
  await mode("good");
  await cli.probe(source, control.signal);
  const items = await cli.items(source, control.signal);
  assert.equal(items.length, 2);
  assert.notEqual(items[0]?.itemId, items[1]?.itemId);
  assert.equal(items[0]?.field, "credential");
  assert.ok(!JSON.stringify(items).includes(secret.trim()));
  const data = await cli.read(source, ref, control.signal);
  assert.equal(Buffer.from(data).toString(), secret);
  data.fill(0);
  await assert.rejects(
    cli.read(source, { ...ref, itemId: "b".repeat(26) }, control.signal),
    /vault_unavailable/,
  );
  await mode("wait");
  const job = cli.read(source, ref, control.signal);
  await t.waitFor(async () => readFile(join(root, "ready")));
  control.abort();
  await assert.rejects(job, /^Error: cancelled$/);
  await assert.rejects(
    onePassword({ ...params, timeoutMs: 50 }).probe(source, new AbortController().signal),
    /vault_timeout/,
  );
  assert.deepEqual((await readdir(root)).sort(), ["fake op.cjs", "mode", "ready"]);
});

test("常用密钥只保存引用，检查后清零，移除时核对影响、原子保存、作废在途读取", async (t) => {
  let state: VaultSettings = { revision: 0, sources: [], saved: [] };
  let fail = false;
  const bytes = Buffer.from(randomUUID());
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<Uint8Array>();
  const driver: Driver = {
    probe: async () => {},
    items: async () => [],
    read: async (_, r) => {
      if (r.field === "invalid") throw new Error(bytes.toString());
      if (r.field !== "slow") return bytes;
      started.resolve();
      return gate.promise;
    },
  };
  const store = createVaults(
    {
      load: async () => state,
      async save(next) {
        if (fail) throw new Error("disk");
        state = next;
      },
    },
    { onepassword: driver },
  );
  t.after(() => store.close());
  const api = store.handlers;
  const events: unknown[] = [];
  store.subscribe((event) => events.push(event));
  const [a, b] = await Promise.all([api.add(config), api.add({ ...config, name: "个人" })]);
  await api.rename({ sourceId: a.sourceId, name: "工作室" });
  const reference = { ...ref, sourceId: a.sourceId };
  await api.save({ name: "测试站", vault: "测试", reference });
  const before = await api.list({});
  await api.save({
    name: "测试站",
    vault: "个人",
    reference: { ...reference, sourceId: b.sourceId },
  });
  await assert.rejects(
    api.remove({ sourceId: a.sourceId, revision: before.revision }),
    /vault_changed/,
  );
  assert.ok(!JSON.stringify([events, state]).includes(bytes.toString()));
  await assert.rejects(api.check({ ...reference, field: "invalid" }), /^Error: vault_unavailable$/);
  assert.deepEqual(await api.check(reference), { ok: true });
  assert.ok(bytes.every((x) => !x));
  const slow = store.resolve({ ...reference, field: "slow" });
  await started.promise;
  const request = { sourceId: a.sourceId, revision: state.revision };
  fail = true;
  await assert.rejects(api.remove(request));
  assert.equal(state.saved.length, 2);
  fail = false;
  await api.remove(request);
  const late = Buffer.from(randomUUID());
  gate.resolve(late);
  await assert.rejects(slow, /vault_removed/);
  assert.ok(late.every((x) => !x));
  await assert.rejects(store.resolve(reference), /vault_removed/);
  assert.deepEqual(
    state.saved.map((s) => s.reference.sourceId),
    [b.sourceId],
  );
  assert.deepEqual(state.sources, [b]);
  assert.equal(events.length, 6);
});
