import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type HomeFrame,
  type HomeReply,
  parseRemoteInvite,
  type RemoteTransport,
  remoteClient,
  remoteKey,
  remoteUUID,
} from "@olivercode/contracts";
import { Devices } from "../src/devices.ts";
import { encryptedHost } from "../src/home.ts";
import { fixture } from "./fixture.ts";

function invitation(d: Devices) {
  const link = d.issue("http://127.0.0.1:12345", true);
  const pin = parseRemoteInvite(new URL(link.url).hash);
  assert.ok(pin?.fingerprint);
  return { ...pin, fingerprint: pin.fingerprint };
}

test("家庭密文只让核对过的主机接收，改动、重复和明文都不能进入业务层", async (t) => {
  const f = fixture(t);
  const { hostId, code, fingerprint } = invitation(f.devices);
  const identity = { hostId, secret: f.devices.homeIdentity() };
  let calls = 0;
  let now = Date.now();
  const receive = encryptedHost(
    identity,
    async (m, ctrl) => {
      calls++;
      return f.dispatch(m, ctrl);
    },
    () => now,
  );
  const frames: Array<HomeFrame | HomeReply> = [];
  const send: RemoteTransport = async (m) => {
    if (m.type !== "sealed" && m.type !== "open") assert.fail("unexpected plain data");
    const ctrl = new AbortController();
    try {
      const reply = await receive(m, ctrl);
      frames.push(m, reply);
      return reply;
    } finally {
      ctrl.abort();
    }
  };
  const device = await remoteKey(fingerprint);
  const client = remoteClient(send, device, hostId);
  const pair = await client.request({ type: "pair", code, name: "私人手机", kind: "phone" });
  assert.equal(pair.type, "pair");
  f.devices.decide({
    requestId: pair.request.requestId,
    allow: true,
    permissions: ["progress", "details", "respond"],
  });
  const list = await client.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(list.tasks[0]?.title, "核对进度");
  assert.equal(
    (await client.request({ type: "conversation", taskId: "demo" })).type,
    "conversation",
  );
  const raw = JSON.stringify(frames);
  for (const secret of [
    hostId,
    code,
    "私人手机",
    "核对进度",
    "git status",
    "requestId",
    "taskId",
    "ed25519:",
  ])
    assert.ok(!raw.includes(secret));
  const before = calls;
  const packet = frames.at(-2);
  const stale = frames.at(-1);
  assert.ok(packet?.type === "sealed");
  assert.ok(stale?.type === "sealed");
  const ctrl = new AbortController();
  assert.deepEqual(await receive(packet, ctrl), { type: "invalid" });
  assert.deepEqual(await receive(frames[0], ctrl), { type: "invalid" });
  assert.deepEqual(
    await receive({ type: "hello", protocol: 1, version: "1", features: [] }, ctrl),
    { type: "invalid" },
  );
  assert.equal(calls, before);
  const altered = remoteClient(
    async (m) => {
      if (m.type !== "sealed") return send(m);
      const bytes = Buffer.from(m.data, "base64url");
      bytes[0] = (bytes[0] ?? 0) ^ 1;
      return send({ ...m, data: bytes.toString("base64url") });
    },
    device,
    hostId,
  );
  await assert.rejects(altered.request({ type: "tasks" }), /home_connection_lost/);
  assert.equal(calls, before);
  const other = fixture(t);
  const changed = encryptedHost({ hostId, secret: other.devices.homeIdentity() }, async () =>
    assert.fail(),
  );
  const different = remoteClient((m) => changed(m, ctrl), device, hostId);
  assert.deepEqual(await different.request({ type: "tasks" }), {
    type: "error",
    code: "wrong_host",
  });
  const mismatched = remoteClient(
    async (m) => (m.type === "sealed" ? stale : send(m)),
    device,
    hostId,
  );
  await assert.rejects(mismatched.hello(), /home_connection_lost/);
  const damagedReply = remoteClient(
    async (m) => {
      const response = (await send(m)) as HomeReply;
      if (response.type !== "sealed") return response;
      const bytes = Buffer.from(response.data, "base64url");
      bytes[1] = (bytes[1] ?? 0) ^ 1;
      return { ...response, data: bytes.toString("base64url") };
    },
    device,
    hostId,
  );
  await assert.rejects(damagedReply.hello(), /home_connection_lost/);
  now += 300001;
  assert.equal((await client.request({ type: "tasks" })).type, "tasks");
  const id = f.devices.list()[0]?.deviceId;
  assert.ok(id);
  f.devices.revoke(id);
  assert.deepEqual(await client.request({ type: "tasks" }), { type: "error", code: "unpaired" });
});

test("家庭设备保留原指纹。并发读取可乱序，断线和主机重启后只查同意回执", async (t) => {
  const f = fixture(t);
  const { hostId, code, fingerprint } = invitation(f.devices);
  const keys = await remoteKey(fingerprint);
  const identity = { hostId, secret: f.devices.homeIdentity() };
  const receive = encryptedHost(identity, f.dispatch);
  let reply: HomeReply | undefined;
  let lost = false;
  const send: RemoteTransport = async (m) => {
    const c = new AbortController();
    try {
      const response = await receive(m, c);
      if (lost && f.receipts.size) {
        lost = false;
        throw new Error("offline");
      }
      if (m.type === "sealed") reply = response;
      return response;
    } finally {
      c.abort();
    }
  };
  const client = remoteClient(send, keys, hostId);
  const pair = await client.request({ type: "pair", code, kind: "phone", name: "手机" });
  assert.equal(pair.type, "pair");
  f.devices.decide({
    requestId: pair.request.requestId,
    allow: true,
    permissions: ["progress", "details", "respond"],
  });
  const both = await Promise.all([
    client.request({ type: "tasks" }),
    client.request({ type: "conversation", taskId: "demo" }),
  ]);
  assert.deepEqual(
    both.map((v) => v.type),
    ["tasks", "conversation"],
  );
  assert.ok(reply?.type === "sealed");
  const commandId = remoteUUID();
  lost = true;
  await assert.rejects(
    client.request({
      type: "approve",
      taskId: "demo",
      turnId: "turn",
      optionId: "yes",
      requestId: "read",
      commandId,
    }),
    /home_connection_lost/,
  );
  const receipt = await client.request({ type: "receipt", commandId });
  assert.equal(receipt.type, "receipt");
  assert.equal(receipt.status, "done");
  assert.equal(f.receipts.size, 1);
  f.devices.db.close();
  const reopened = new Devices(f.file, () => {});
  try {
    assert.equal(invitation(reopened).fingerprint, fingerprint);
  } finally {
    reopened.db.close();
  }
});
