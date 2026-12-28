import { strict as assert } from "node:assert";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AppSettings, type ManagedPolicy } from "@olivercode/contracts";
import { createSettings } from "../../desktop/src/storage.ts";
import { allowClient, allowRemote, checkAccess, restrictSettings } from "../src/limits.ts";
import {
  checkedPolicy,
  protectedFile,
  selectPolicy,
  signedPolicy,
  template,
} from "../src/policy.ts";

const policy: ManagedPolicy = {
  schema: 1,
  revision: 3,
  agents: ["codex", "claude"],
  permissionCeiling: "ask",
  disabled: ["network", "mcp", "layoutScripts"],
  lockedAgents: ["codex"],
  support: "IT <服务台> & 分机 300",
  locked: { theme: "light" },
  defaults: { motion: "fast" },
};
test("只允许管理员文件或系统规则中的一种；损坏、旧格式和过期都阻止启用", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "policy.json");
  const raw = JSON.stringify(policy);
  await writeFile(path, raw);
  await assert.rejects(protectedFile(path));
  assert.throws(
    () => selectPolicy(path, raw, { source: "registry", raw, path: "HKLM" }),
    /conflict/,
  );
  assert.deepEqual(selectPolicy(path, raw).policy, policy);
  assert.throws(() => checkedPolicy({ ...policy, schema: 0 }), /invalid/);
  assert.throws(() => checkedPolicy({ ...policy, unknown: true }), /invalid/);
  assert.throws(() => checkedPolicy({ ...policy, expiresAt: 1 }, 2), /expired/);
  assert.throws(() => checkedPolicy(policy, 0, 5), /rollback/);
  assert.match(template("mdm", policy), /&lt;服务台&gt; &amp;/);
  assert.match(template("admx", policy), /class="Machine"/);
  assert.match(template("adml", policy), /服务台/);
  assert.match(template("reg", policy), /HKEY_LOCAL_MACHINE/);
});
test("锁定项覆盖显示，默认值可改，用户较严的权限与原本主题仍保留", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "settings.json");
  await writeFile(
    path,
    JSON.stringify({ theme: "dark", newTask: { agentId: "other", permission: "all" } }),
  );
  const settings = await createSettings(dir, undefined, undefined, policy);
  const before = await settings.handlers.get({});
  assert.equal(before.newTask?.permission, "ask");
  assert.equal(before.newTask?.agentId, undefined);
  assert.equal(before.theme, "light");
  await assert.rejects(settings.handlers.set({ theme: "system" }), /managed_policy/);
  assert.equal((await settings.handlers.set({ motion: "off" })).motion, "off");
  await settings.close();
  assert.equal(JSON.parse(await readFile(path, "utf8")).theme, "dark");
  assert.equal(
    restrictSettings(AppSettings.parse({}), { ...policy, permissionCeiling: "all" }).newTask
      .permission,
    "ask",
  );
  assert.throws(() => checkAccess(policy, "setup", "configure", { agentId: "codex" }), /managed/);
  const fields = checkedPolicy({ ...policy, lockedAgentFields: { claude: ["path", "args"] } });
  const configure = (patch: object) =>
    checkAccess(fields, "setup", "configure", { agentId: "claude", ...patch });
  configure({ name: "工作", args: undefined });
  configure({ color: "green" });
  assert.throws(() => configure({ path: null }), /managed/);
  assert.throws(() => configure({ args: [] }), /managed/);
  assert.throws(() => configure({ reset: true }), /managed/);
  assert.throws(
    () => checkAccess(fields, "setup", "removeCustom", { agentId: "claude" }),
    /managed/,
  );
  assert.throws(
    () => checkedPolicy({ ...policy, lockedAgentFields: { claude: ["unknown"] } }),
    /invalid/,
  );
  assert.throws(() => checkAccess(policy, "engine", "request", { agentId: "other" }), /managed/);
  assert.throws(() => checkAccess(policy, "remote", "plan", { mode: "lan" }), /managed/);
  assert.throws(() => checkAccess(policy, "remote", "enable", {}), /managed/);
  assert.throws(() => checkAccess(policy, "flows", "configure", {}), /managed/);
  checkAccess(policy, "remote", "disable", {});
  checkAccess(policy, "remote", "revoke", {});
  const tunnel = checkedPolicy({ ...policy, disabled: ["tunnel"] });
  checkAccess(tunnel, "remote", "plan", { mode: "lan" });
  assert.throws(() => checkAccess(tunnel, "remote", "plan", { mode: "tailscale" }), /managed/);
  assert.equal(allowRemote(policy), false);
  assert.equal(allowClient({ ...policy, clients: ["desktop"] }, "cli"), false);
});
test("本机模拟分发，签名、离线有效期、撤销旧公钥和版本下限", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc-signed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = join(dir, "cache");
  const key = generateKeyPairSync("ed25519");
  const next = generateKeyPairSync("ed25519");
  function packet(revision: number, keyId = "a", pair = key) {
    const body = JSON.stringify({ ...policy, revision, expiresAt: 900 });
    return {
      body,
      keyId,
      signature: sign(null, Buffer.from(body), pair.privateKey).toString("base64"),
    };
  }
  const keys = new Map([["a", key.publicKey.export({ type: "spki", format: "pem" }).toString()]]);
  let reply: ReturnType<typeof packet> | undefined;
  const read = (at = 200) =>
    signedPolicy(
      {
        keys,
        minimum: 1,
        async download() {
          if (!reply) throw Error();
          return reply;
        },
      },
      cache,
      at,
    );
  await assert.rejects(read(), /offline/);
  reply = packet(3);
  assert.equal((await read()).source, "remote");
  reply = packet(2);
  await assert.rejects(read(), /rollback/);
  reply = { ...packet(4), body: packet(5).body };
  await assert.rejects(read(), /signature/);
  reply = undefined;
  assert.equal((await read()).source, "cache");
  await assert.rejects(read(900), /expired/);
  keys.delete("a");
  keys.set("b", next.publicKey.export({ type: "spki", format: "pem" }).toString());
  await assert.rejects(read(), /signature/);
  reply = packet(6, "b", next);
  assert.equal((await read()).policy.revision, 6);
});
