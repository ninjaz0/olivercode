import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { fixture } from "../../remote/test/fixture.ts";
import { createNotices } from "../src/index.ts";
import { destination } from "../src/push.ts";

test("本机假推送与四种机器人只收固定提醒，前台、旁问、旧进度和重复不发", async (t) => {
  const f = fixture(t);
  await f.pair();
  const device = f.devices.list()[0]?.deviceId;
  assert.ok(device);
  const packets: Buffer[] = [];
  const local = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    packets.push(Buffer.concat(chunks));
    res.writeHead(201).end();
  });
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  t.after(() => local.close());
  const addr = local.address();
  assert.ok(addr && typeof addr !== "string");
  const sender = createNotices(
    f.devices.db,
    {
      deliver: async ({ body, headers }, signal) => {
        const response = await fetch(`http://127.0.0.1:${addr.port}`, {
          method: "POST",
          headers,
          body,
          signal,
        });
        return response.status;
      },
    },
    () => f.devices.list(),
  );
  const receiver = createECDH("prime256v1");
  const pub = receiver.generateKeys();
  const auth = randomBytes(16);
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/fixture:long-endpoint",
    p256dh: pub.toString("base64url"),
    auth: auth.toString("base64url"),
  };
  assert.throws(() => destination({ ...subscription, endpoint: "https://localhost/internal" }));
  assert.throws(() =>
    destination({ ...subscription, endpoint: "https://fcm.googleapis.com.invalid/fcm/send/test" }),
  );
  const signal = new AbortController().signal;
  await sender.subscribe(device, crypto.randomUUID(), subscription, signal);
  const task = { ...f.task, state: "completed" as const, updatedAt: 5 };
  for (const [kind, url] of Object.entries({
    feishu: "open.feishu.cn",
    dingtalk: "oapi.dingtalk.com",
    wecom: "qyapi.weixin.qq.com",
    custom: "service.invalid",
  }) as ["feishu" | "dingtalk" | "wecom" | "custom", string][]) {
    await sender.robot({ kind, url: `https://${url}/sensitive` });
    const next = { ...task, turnId: kind };
    await sender.update(next, 1, signal);
    await sender.update(next, 2, signal);
    assert.equal(packets.length, 2);
    const [data, group] = packets;
    assert.ok(data && group);
    assert.ok(!data.includes(task.taskId) && !data.includes("有任务做完了"));
    assert.ok(
      group.includes("有任务做完了") && !group.includes(task.title) && !group.includes(task.taskId),
    );
    const ephemeral = data.subarray(21, 86);
    const shared = receiver.computeSecret(ephemeral);
    const ikm = Buffer.from(
      hkdfSync(
        "sha256",
        shared,
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), pub, ephemeral]),
        32,
      ),
    );
    const derive = (label: string, length: number) =>
      Buffer.from(
        hkdfSync("sha256", ikm, data.subarray(0, 16), `Content-Encoding: ${label}\0`, length),
      );
    const dec = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
    dec.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([dec.update(data.subarray(86, -16)), dec.final()]);
    assert.equal(plain.at(-1), 2);
    assert.ok(!plain.includes(task.title) && !plain.includes(task.taskId));
    const { body, locator } = JSON.parse(plain.subarray(0, -1).toString());
    assert.equal(body, "有任务做完了");
    assert.equal((await sender.state(device, locator)).taskId, task.taskId);
    assert.equal((await sender.state("other", locator)).taskId, undefined);
    packets.length = 0;
  }
  await sender.update({ ...task, sideOf: "parent" }, 3, signal);
  await sender.update({ ...task, nothingToReport: true }, 4, signal);
  await sender.update({ ...task, updatedAt: 1 }, 5, signal);
  sender.presence(device, task.taskId);
  await sender.update(task, 6, signal);
  assert.equal(packets.length, 0);
  await sender.idle();
});

test("系统加密暂时锁定时保留原密钥，内存地址重启后失效", async (t) => {
  const f = fixture(t);
  const store = new Map<string, string>();
  let locked = false;
  const start = () =>
    createNotices(
      f.devices.db,
      {
        vault: async (r) => {
          if (locked) return { storage: "memory" };
          if (r.action === "put") store.set(r.name, r.value);
          if (r.action === "delete") store.delete(r.name);
          return { storage: "encrypted", value: store.get(r.name) };
        },
      },
      () => [],
    );
  const original = (await start().state("phone")).publicKey;
  locked = true;
  await assert.rejects(() => start().state("phone"));
  assert.equal(store.size, 1);
  locked = false;
  assert.equal((await start().state("phone")).publicKey, original);
  const temporary = createNotices(f.devices.db, {}, () => []);
  await temporary.robot({ kind: "custom", url: "https://example.invalid/path" });
  assert.deepEqual(await temporary.robotStatus(), { kind: "custom", memory: true, failed: false });
  const after = createNotices(f.devices.db, {}, () => []);
  assert.equal((await after.robotStatus()).kind, undefined);
});
