import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createVault, VaultCall, vaultClient } from "../src/vault.ts";

test("保险箱只存系统返回的密文，密文挪到另一个名字或读失败都不泄漏", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-vault-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const map = new Map<string, string>();
  let available = true;
  const cipher = {
    isAsyncEncryptionAvailable: async () => available,
    getSelectedStorageBackend: () => "gnome_libsecret" as const,
    encryptStringAsync: async (value: string) => {
      const id = crypto.randomUUID();
      map.set(id, value);
      return Buffer.from(id);
    },
    decryptStringAsync: async (bytes: Buffer) => ({
      result: map.get(bytes.toString()) ?? "",
      shouldReEncrypt: false,
    }),
  };
  const a = "ai/a/TOKEN/one",
    b = "ai/b/TOKEN/two",
    value = "temp-secret-only";
  const vault = createVault(root, cipher, "linux");
  assert.equal((await vault({ action: "put", name: a, value })).storage, "encrypted");
  const dir = join(root, "vault");
  const [first] = await readdir(dir);
  assert.ok(first);
  assert.ok(!(await readFile(join(dir, first), "utf8")).includes(value));
  assert.equal((await createVault(root, cipher)({ action: "get", name: a })).value, value);
  await vault({ action: "put", name: b, value: "second" });
  const second = (await readdir(dir)).find((f) => f !== first);
  assert.ok(second);
  await rename(join(dir, first), join(dir, second));
  await assert.rejects(vault({ action: "get", name: b }), { message: "vault_failed" });
  await vault({ action: "delete", name: b });
  await assert.rejects(vault({ action: "get", name: "../escape" }), { message: "vault_failed" });
  for (const fallback of [
    createVault(root, { ...cipher, getSelectedStorageBackend: () => "basic_text" }, "linux"),
    vault,
  ]) {
    available = fallback !== vault;
    assert.equal((await fallback({ action: "put", name: b, value })).storage, "memory");
    assert.equal((await fallback({ action: "get", name: b })).value, value);
    assert.deepEqual(await readdir(dir), []);
    await fallback({ action: "delete", name: b });
  }
});
test("引擎按请求号领取，关闭会拒绝尚未返回的请求", async () => {
  const stop = new AbortController();
  const ids: number[] = [];
  const client = vaultClient((msg) => {
    ids.push(VaultCall.parse(msg).id);
  }, stop.signal);
  const first = client.call({ action: "get", name: "ai/one" });
  const second = client.call({ action: "get", name: "ai/two" });
  assert.deepEqual(ids, [1, 2]);
  client.receive({ type: "vaultResult", id: 2, reply: { storage: "memory", value: "test" } });
  assert.equal((await second).value, "test");
  stop.abort();
  await assert.rejects(first, { message: "vault_failed" });
});

test("加密临时失败只留在本次进程，重新打开不能读到旧值", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-vault-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "ai/instance/API_KEY/new";
  const value = "only-for-test";
  const cipher = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "gnome_libsecret" as const,
    encryptStringAsync: async () => {
      throw new Error(value);
    },
    decryptStringAsync: async () => {
      throw new Error(value);
    },
  };
  const vault = createVault(root, cipher);
  assert.deepEqual(await vault({ action: "put", name, value }), { storage: "memory" });
  assert.equal((await vault({ action: "get", name })).value, value);
  assert.deepEqual(await readdir(join(root, "vault")), []);
  await assert.rejects(createVault(root, cipher)({ action: "get", name }), {
    message: "vault_failed",
  });
});
