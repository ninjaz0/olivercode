import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  PAIR_LIFETIME,
  RemoteCall,
  type RemoteWire,
  remoteClient,
  remoteKey,
} from "@olivercode/contracts";
import { Devices } from "../src/devices.ts";
import { protocol } from "../src/protocol.ts";
import { fixture } from "./fixture.ts";

const approve = {
  type: "approve",
  taskId: "demo",
  turnId: "turn",
  requestId: "read",
  optionId: "yes",
  commandId: crypto.randomUUID(),
} as const;
const refused = (code: string) => ({ type: "error", code });

test("同名设备争抢二维码，仅一人能等核对，过期、拒绝、撤销互不混淆", async (t) => {
  const f = fixture(t);
  const a = await f.client(),
    b = await f.client();
  const pair = { type: "pair", kind: "phone", name: "手机", code: f.invite() } as const;
  const results = await Promise.all([a.request(pair), b.request(pair)]);
  assert.equal(results.filter((r) => r.type === "pair").length, 1);
  assert.ok(results.some((r) => r.type === "error" && r.code === "pair_used"));
  const winner = results[0]?.type === "pair" ? a : b;
  assert.deepEqual(await winner.request({ type: "tasks" }), refused("pending"));
  const request = f.devices.pending();
  assert.ok(request);
  f.advance(PAIR_LIFETIME);
  assert.throws(
    () =>
      f.devices.decide({ requestId: request.requestId, allow: true, permissions: ["progress"] }),
    /pair_expired/,
  );
  assert.deepEqual(await winner.request({ type: "session" }), refused("pair_expired"));
  assert.deepEqual(await winner.request({ ...pair, code: f.invite() }).then((r) => r.type), "pair");
  f.devices.cancel();
  assert.deepEqual(await winner.request({ type: "session" }), refused("denied"));
  const first = await f.pair(),
    second = await f.pair();
  const device = f.devices.list()[0];
  assert.ok(device);
  f.devices.revoke(device.deviceId);
  assert.deepEqual(await first.request({ type: "tasks" }), refused("unpaired"));
  assert.equal((await second.request({ type: "tasks" })).type, "tasks");
  f.advance(30 * 86400000);
  assert.deepEqual(await second.request({ type: "tasks" }), refused("unpaired"));
});
test("协议、能力、主机、签名、随机挑战和桌面私有入口", async (t) => {
  const f = fixture(t);
  const hello = {
    type: "hello",
    protocol: 1,
    version: "1",
    features: ["tasks", "unknown"],
  } as const;
  assert.deepEqual(await f.send({ ...hello, features: [], protocol: 2 }), refused("upgrade_host"));
  assert.deepEqual(
    await f.send({ ...hello, features: [], protocol: 0 }),
    refused("upgrade_client"),
  );
  assert.deepEqual(await f.dispatch({ type: "hello" }, new AbortController()), refused("invalid"));
  assert.deepEqual(
    await remoteClient(f.send, await remoteKey(), crypto.randomUUID()).hello(),
    refused("wrong_host"),
  );
  let wire: RemoteWire | undefined;
  const c = await f.pair(undefined, async (message) => {
    if (message.type === "call") wire = message;
    return f.send(message);
  });
  await c.request({ type: "tasks" });
  assert.ok(wire?.type === "call");
  assert.deepEqual(await f.send(wire), refused("challenge_expired"));
  const publicKey = wire.publicKey;
  const altered = await f.client((m) => f.send(m.type === "call" ? { ...m, publicKey } : m));
  assert.deepEqual(await altered.request({ type: "tasks" }), refused("invalid_proof"));
  const old = await f.client((m) => {
    if (m.type === "call") f.advance(60001);
    return f.send(m);
  });
  assert.deepEqual(await old.request({ type: "session" }), refused("challenge_expired"));
  for (const type of ["trust", "login", "submit", "pickFolder", "start", "input", "enable"])
    assert.ok(!RemoteCall.safeParse({ type }).success);
  assert.ok(!RemoteCall.safeParse({ ...approve, permission: "all" }).success);
  const limited = await f.pair(undefined, (m) =>
    f.send(m.type === "hello" ? { ...m, features: ["tasks"] } : m),
  );
  assert.deepEqual(
    await limited.request({ type: "conversation", taskId: "demo" }),
    refused("unsupported"),
  );
  const db = readFileSync(f.file);
  assert.ok(!db.includes(publicKey));
});
test("缩权立即中断已授权的传输，不能凭旧授权扩大或猜任务编号", async (t) => {
  const f = fixture(t);
  const ctrl = new AbortController();
  const c = await f.pair(undefined, (m) => f.dispatch(m, ctrl));
  assert.deepEqual(await c.request(approve), refused("forbidden"));
  assert.deepEqual(
    await c.request({ type: "conversation", taskId: "hidden" }),
    refused("forbidden"),
  );
  const list = await c.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(list.tasks.length, 1);
  assert.ok(!JSON.stringify(list).includes("private"));
  const d = f.devices.list()[0];
  assert.ok(d);
  f.devices.narrow({
    deviceId: d.deviceId,
    revision: 1,
    permissions: ["progress"],
    taskIds: ["demo"],
  });
  assert.ok(ctrl.signal.aborted);
  assert.throws(
    () => f.devices.narrow({ deviceId: d.deviceId, revision: 2, permissions: ["details"] }),
    /stale/,
  );
  assert.throws(
    () => f.devices.narrow({ deviceId: d.deviceId, revision: 2, permissions: ["progress"] }),
    /stale/,
  );
});
test("断线只查回执，重启后仍可查，重复同意只生效一次", async (t) => {
  const f = fixture(t);
  let handler = f.dispatch;
  const c = await f.pair(["progress", "details", "respond"], async (m) => {
    const ctrl = new AbortController();
    try {
      return await handler(m, ctrl);
    } finally {
      ctrl.abort();
    }
  });
  const denied = await f.pair();
  const page = await c.request({ type: "conversation", taskId: "demo" });
  assert.equal(page.type, "conversation");
  assert.ok(!JSON.stringify(page).includes("remember"));
  assert.deepEqual(await c.request({ ...approve, turnId: "earlier" }), refused("stale"));
  assert.deepEqual(await c.request({ ...approve, optionId: "remember" }), refused("desktop_only"));
  f.approval.detailsMissing = true;
  assert.deepEqual(await c.request(approve), refused("desktop_only"));
  f.approval.detailsMissing = false;
  await Promise.all([c.request(approve), c.request(approve)]);
  const query = { type: "receipt", commandId: approve.commandId } as const;
  assert.equal(((await denied.request(query)) as { status: string }).status, "unknown");
  assert.deepEqual(await c.request({ ...approve, optionId: "no" }), refused("command_id_reused"));
  assert.deepEqual(
    await c.request({ ...approve, commandId: crypto.randomUUID() }),
    refused("stale"),
  );
  f.devices.db.close();
  const reopened = new Devices(f.file, () => {});
  f.defer(() => reopened.db.close());
  handler = protocol(reopened, f.backend);
  assert.equal(((await c.request(query)) as { status: string }).status, "done");
  assert.equal(((await c.request(approve)) as { status: string }).status, "done");
  assert.equal(f.receipts.size, 1);
  assert.equal(
    (await c.request({ type: "conversation", taskId: "demo", cursor: page.cursor })).type,
    "conversation",
  );
});
test("长轮询用可见快照，过期和换主机时重新取，撤销期间不得写入", async (t) => {
  const f = fixture(t);
  const c = await f.pair(["progress", "details", "respond"]);
  const list = await c.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(
    (await c.request({ type: "tasks", cursor: list.cursor, waitMs: 2 })).type,
    "unchanged",
  );
  assert.equal(
    (await c.request({ type: "tasks", cursor: { ...list.cursor, hostId: crypto.randomUUID() } }))
      .type,
    "tasks",
  );
  f.task.title = "完成了";
  assert.equal((await c.request({ type: "tasks", cursor: list.cursor })).type, "tasks");
  assert.equal(f.listeners.size, 0);
  f.backend.beforeWrite = async () => f.devices.revoke(f.devices.list()[0]?.deviceId ?? "");
  assert.equal((await c.request(approve)).type, "error");
  assert.equal(f.receipts.size, 0);
});
test("密钥卡只留在电脑上，私有表单和隐藏输入不投影或接受回答", async (t) => {
  const f = fixture(t);
  const c = await f.pair(["progress", "details", "respond", "compose"]);
  f.task.secret = {
    taskId: "demo",
    turnId: "turn",
    requestId: "secret-request",
    service: "private-service",
    field: "private-field",
    purpose: "private-purpose",
    expiresAt: Date.now() + 60000,
  };
  f.entries.push({
    kind: "question",
    taskId: "demo",
    turnId: "turn",
    entryId: "ask",
    at: 1,
    question: {
      requestId: "private-question",
      message: "private-form",
      status: "pending",
      schema: { properties: { key: { type: "string", format: "password" } } },
    },
  });
  f.approval.rawInput = JSON.stringify({ token: "sensitive-test-example" });
  const view = await c.request({ type: "conversation", taskId: "demo" });
  assert.equal(view.type, "conversation");
  assert.doesNotMatch(JSON.stringify(view), /private-|sensitive-test-example/);
  assert.equal(view.entries.length, 1);
  const send = {
    type: "send",
    taskId: "demo",
    turnId: "turn",
    commandId: crypto.randomUUID(),
    text: "先核对一下",
  } as const;
  assert.deepEqual(await c.request(send), refused("desktop_only"));
  f.task.secret = undefined;
  assert.deepEqual(await c.request(approve), refused("desktop_only"));
  assert.deepEqual(
    await c.request({
      type: "answer",
      taskId: "demo",
      turnId: "turn",
      commandId: crypto.randomUUID(),
      requestId: "private-question",
      answer: { key: "example" },
    }),
    refused("desktop_only"),
  );
  assert.equal(f.receipts.size, 0);
  assert.equal(
    (await c.request({ ...send, text: "列出 token 和密码这两个词出现的位置" })).type,
    "receipt",
  );
});

test("任务范围和只读终端，登录窗口、其他任务、已替换的进程和敏感文件不传", async (t) => {
  const f = fixture(t);
  const base = { title: "调试", taskId: "demo", projectDir: f.dir, running: true, startedAt: 1 };
  const replayed: string[] = [];
  const request = f.backend.engine.request;
  f.backend.engine.request = async (q) => {
    if (q.type === "tasks")
      return { type: "tasks", tasks: [f.task, { ...f.task, taskId: "other" }] };
    if (q.type === "task_changes")
      return {
        type: "task_changes",
        changes: [{ path: ".env.local", kind: "added", binary: false }],
        skipped: [],
      };
    return request(q);
  };
  f.backend.terminal = {
    async list() {
      return {
        terminals: [
          { ...base, terminalId: "ok", instance: "a" },
          { ...base, terminalId: "login", instance: "b", loginAgentId: "test" },
          { ...base, terminalId: "other", instance: "c", taskId: "other" },
          { ...base, terminalId: "old", instance: "d" },
        ],
      };
    },
    async replay({ terminalId, instance }) {
      replayed.push(terminalId);
      return {
        data: "hello token=hidden-example",
        seq: 1,
        instance: terminalId === "old" ? "x" : instance,
      };
    },
  };
  const handler = protocol(f.devices, f.backend);
  const c = await f.pair(["progress", "details", "compose", "terminal"], async (m) => {
    const ctrl = new AbortController();
    try {
      return await handler(m, ctrl);
    } finally {
      ctrl.abort();
    }
  });
  const d = f.devices.list()[0];
  assert.ok(d);
  f.devices.narrow({ ...d, taskIds: ["demo"] });
  const list = await c.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.deepEqual(
    list.tasks.map((t) => t.taskId),
    ["demo"],
  );
  assert.deepEqual(await c.request({ type: "terminal", taskId: "other" }), refused("forbidden"));
  assert.deepEqual(await c.request({ type: "terminal", taskId: "demo" }), {
    type: "terminal",
    terminals: [{ title: "调试", running: true, data: "hello [已隐藏]" }],
  });
  assert.deepEqual(replayed, ["ok", "old"]);
  assert.deepEqual(
    await c.request({ type: "diff", taskId: "demo", path: ".env.local" }),
    refused("desktop_only"),
  );
  assert.deepEqual(
    await c.request({
      type: "create",
      taskId: "demo",
      turnId: "turn",
      commandId: crypto.randomUUID(),
      text: "另开一个",
    }),
    refused("forbidden"),
  );
  f.backend.beforeFiles = async () => {
    throw new Error("untrusted_project");
  };
  assert.deepEqual(await c.request({ type: "terminal", taskId: "demo" }), refused("unavailable"));
  assert.deepEqual(replayed, ["ok", "old"]);
  assert.equal(
    (await c.request({ type: "logout", commandId: crypto.randomUUID() })).type,
    "receipt",
  );
  assert.deepEqual(await c.request({ type: "tasks" }), refused("unpaired"));
});
