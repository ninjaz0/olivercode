import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { request } from "node:http";
import { test } from "node:test";
import { FlowDefinition, FlowHook } from "@olivercode/contracts";
import { byteLimit, Inbox, selectFields, verify } from "../src/flows/delivery.ts";
import { Hooks } from "../src/flows/hooks.ts";
import { FlowStore, week } from "../src/flows/store.ts";

const hook = FlowHook.parse({
  kind: "hook",
  eventPath: "event",
  merge: { path: "number", seconds: 10 },
  conditions: [
    { path: "action", op: "equals", value: "opened" },
    { path: "labels.*.name", op: "not", value: "skip" },
  ],
  fields: [
    { name: "题目", path: "body.title" },
    { name: "编号", path: "number" },
    { name: "凭证", path: "meta.access_token" },
  ],
});
function body(event: string, number = "12345678901234567890") {
  return Buffer.from(
    `{"event":"${event}", "number":${number},"action":"opened","labels":[{"name":"bug"}],"title":"第${event}条","meta":{"access_token":"private-value"}}`,
  );
}
const flowId = randomUUID(),
  revision = 1;
function setup() {
  let now = 1000000000;
  const store = new FlowStore(
    ":memory:",
    () => now,
    () => {},
  );
  store.save({
    flowId,
    revision,
    projectDir: "folder",
    enabled: true,
    definition: FlowDefinition.parse({
      title: "测试",
      version: 1,
      agentId: "test",
      permission: "all",
      trigger: hook,
      steps: [{ id: "read", title: "接收", kind: "ask", question: "继续？" }],
    }),
  });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
test("对原始字节验签，条件不能靠空数组通过，保留大编号，敏感路径不能取值", () => {
  const raw = body("a"),
    key = randomUUID();
  for (const encoding of ["base64", "hex"] as const) {
    const sig = createHmac("sha256", key).update(raw).digest(encoding);
    assert.ok(verify({ ...hook, prefix: "v=", encoding }, key, `v=${sig}`, raw));
    assert.ok(
      !verify(
        { ...hook, prefix: "v=", encoding },
        key,
        `v=${sig}`,
        Buffer.from(`${raw.toString()} `),
      ),
    );
  }
  assert.deepEqual(selectFields(hook, raw).input, {
    题目: "第a条",
    编号: "12345678901234567890",
    凭证: "••••",
  });
  for (const labels of [[], [null], [{ name: "normal" }, { name: "skip" }]]) {
    assert.equal(
      selectFields(hook, Buffer.from(JSON.stringify({ ...JSON.parse(raw.toString()), labels })))
        .filter,
      2,
    );
  }
});
test("去重七天，合并固定截止，只取最后事件。删展示日志不影响回执，排队满可重投", () => {
  const { store, advance } = setup(),
    inbox = new Inbox(store);
  const deliver = (id: string, n?: string) => inbox.accept(flowId, revision, body(id, n));
  assert.equal(deliver("a"), 202);
  advance(9999);
  assert.equal(deliver("b"), 202);
  advance(1);
  assert.equal(deliver("c"), 202);
  inbox.due();
  assert.equal(store.live().length, 1);
  assert.equal(store.live()[0]?.input.题目, "第b条");
  // The definition says "all". Outside text may edit files at most.
  assert.equal(store.live()[0]?.flow.definition.permission, "edit");
  store.db.exec("DELETE FROM deliveries");
  assert.equal(deliver("a"), 200);
  for (let i = 0; i < 18; i++) assert.equal(deliver(`e${i}`, String(i)), 202);
  assert.equal(deliver("later", "104"), 429);
  store.db.exec("DELETE FROM windows");
  assert.equal(deliver("later", "104"), 202);
  advance(week - 10000);
  assert.equal(deliver("a"), 202);
  store.db.close();
});
test("只在回环地址收签名 POST，重复并发、超大分块、旧地址、缺字段和轮换", async (t) => {
  const { store } = setup();
  const hooks = new Hooks(store, {
    file: ":memory:",
    clock: { now: store.now, after: () => () => {} },
    trusted: async () => true,
    engine: {
      request: async () => {
        throw new Error();
      },
      subscribe: () => () => {},
    },
    exclusive: (_, work) => work(),
  });
  t.after(async () => {
    await hooks.close();
    store.db.close();
  });
  const key = randomUUID(),
    config = { flowId, revision, rotate: false, secret: key };
  const { url } = await hooks.configure(config);
  assert.ok(url?.startsWith("http://127.0.0.1:"));
  assert.ok(url);
  const send = (data: Buffer, method = "POST", secret: string = key, address = url) =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        address,
        {
          method,
          headers: {
            "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(data).digest("hex")}`,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      if (method === "POST") req.write(data);
      req.end();
    });
  assert.equal(await send(body("a"), "HEAD"), 405);
  assert.equal(await send(body("a"), "POST", "wrong"), 401);
  assert.equal(await send(Buffer.alloc(byteLimit + 1)), 413);
  assert.equal(await send(Buffer.from(body("a").toString().replace("title", "missing"))), 422);
  assert.deepEqual((await Promise.all([send(body("a")), send(body("a"))])).sort(), [200, 202]);
  const next = await hooks.configure({ flowId, revision, rotate: true });
  assert.notEqual(url, next.url);
  assert.equal(await send(body("b")), 404);
  assert.equal(await send(body("b"), "POST", key, next.url), 202);
  const history = JSON.stringify(await hooks.status(flowId));
  for (const data of [key, "private-value", "第b条"]) assert.ok(!history.includes(data));
});

test("正常计数不打码，空敏感字段不能冒充已提供，取值过大单独退回", () => {
  const trigger = FlowHook.parse({
    kind: "hook",
    fields: [
      { path: "tokenCount", name: "计数" },
      { path: "nested.apiKey", name: "值" },
    ],
  });
  assert.deepEqual(
    selectFields(trigger, Buffer.from('{"tokenCount":8,"nested":{"apiKey":"hidden"}}')).input,
    { 计数: 8, 值: "••••" },
  );
  assert.equal(selectFields(trigger, Buffer.from('{"tokenCount":8}')).missing, "值");
  const { store } = setup(),
    inbox = new Inbox(store);
  const long = body("a").toString().replace("第a条", "x".repeat(120001));
  assert.equal(inbox.accept(flowId, revision, Buffer.from(long)), 413);
  assert.equal(inbox.accept(flowId, revision, body("a")), 202);
  store.db.close();
});
test("同一个对象每分钟最多接收六十次新事件，分类裁剪记录不影响去重", () => {
  const { store, advance } = setup(),
    inbox = new Inbox(store);
  for (let i = 1; i <= 60; i++) assert.equal(inbox.accept(flowId, revision, body(String(i))), 202);
  assert.equal(inbox.accept(flowId, revision, body("61")), 429);
  for (let i = 0; i < 26; i++) assert.equal(inbox.accept(flowId, revision, body("1")), 200);
  const count = (kind: string) =>
    store.db.prepare("SELECT count(*) AS n FROM deliveries WHERE kind=?").get(kind)?.n;
  assert.equal(count("normal"), 50);
  assert.equal(count("duplicate"), 20);
  assert.equal(count("rejected"), 1);
  advance(60000);
  assert.equal(inbox.accept(flowId, revision, body("61")), 202);
  store.db.close();
});
