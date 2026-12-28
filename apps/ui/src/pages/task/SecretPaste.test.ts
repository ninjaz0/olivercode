/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { Aliases, taskOwner } from "./SecretAliases.ts";
import { matchingSecrets } from "./SecretChoices.ts";
import { sensitiveSpans } from "./SecretPaste.ts";

test("先在本机找出整段、行内和多行的密钥，替换后保留无关原文和引号", () => {
  const text =
    '说明 😀\r\nexport API_KEY="  value 1  "\r\nAPI_KEY=sk-proj-12345678901234567\r\nAuthorization: Bearer abcdefgh1234567890\r\n{"password":"a b c d"}\n-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----\n说明';
  const spans = sensitiveSpans(text);
  assert.deepEqual(
    spans.map((x) => text.slice(x.start, x.end)),
    [
      "  value 1  ",
      "sk-proj-12345678901234567",
      "abcdefgh1234567890",
      "a b c d",
      "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----",
    ],
  );
  const store = new Aliases();
  const safe = store.replace(text, spans, "owner");
  assert.equal(
    safe.replace(/【密钥·[0-9a-f]+】/g, "#"),
    '说明 😀\r\nexport API_KEY="#"\r\nAPI_KEY=#\r\nAuthorization: Bearer #\r\n{"password":"#"}\n#\n说明',
  );
  const list = store.get();
  assert.equal(new Set(list.map((x) => x.code)).size, 5);
  assert.deepEqual(
    list.map((x) => x.line),
    [2, 3, 4, 5, 6],
  );
  assert.ok(!JSON.stringify(list).includes("value 1"));
  for (const [i, row] of list.entries()) {
    assert.equal(store.take("another", row), undefined);
    assert.equal(store.take("owner", row), text.slice(spans[i]?.start, spans[i]?.end));
    assert.equal(store.take("owner", row), undefined);
  }
  assert.equal(store.get().length, 0);
});
test("未加引号的密码保留内部和末尾的标点，连续参数仍各自替换", () => {
  const text =
    "PASSWORD=abc123&tail;more,still}ok!\nTOKEN=one234&\nhttps://example.test/?token=abc123&mode=view&api_key=def456\npassword=uvw345;secret=xyz678";
  const spans = sensitiveSpans(text);
  assert.deepEqual(
    spans.map((x) => text.slice(x.start, x.end)),
    ["abc123&tail;more,still}ok!", "one234&", "abc123", "def456", "uvw345", "xyz678"],
  );
  assert.equal(
    new Aliases().replace(text, spans).replace(/【密钥·[0-9a-f]+】/g, "#"),
    "PASSWORD=#\nTOKEN=#\nhttps://example.test/?token=#&mode=view&api_key=#\npassword=#;secret=#",
  );
});
test("无标识的长段落和说明照常输入，换成附件前先替换，分开的任务和过期的代号不能取值", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const long = "请帮我说明 API_KEY 和密钥的用途。\n".repeat(5000);
  assert.deepEqual(sensitiveSpans(long), []);
  const text = `${long}token=abc123456`;
  const store = new Aliases();
  const draft = {};
  const safe = store.replace(text, sensitiveSpans(text), draft);
  assert.equal(safe.includes("abc123456"), false);
  const task = { taskId: "t", agentId: "one", projectDir: "/tmp" };
  store.bind(draft, ["别的消息"], "wrong");
  store.bind(draft, [safe], taskOwner(task));
  const first = store.get()[0];
  assert.ok(first);
  assert.equal(first.owner, taskOwner(task));
  for (const change of [{ agentId: "other" }, { projectDir: "/else" }, { taskId: "copy" }])
    assert.equal(store.take(taskOwner({ ...task, ...change }), first), undefined);
  t.mock.timers.tick(300001);
  assert.equal(store.get().length, 0);
  assert.equal(store.take(taskOwner(task), first), undefined);
  assert.equal(
    store.replace("token=abc123456", sensitiveSpans("token=abc123456")).includes("abc123456"),
    false,
  );
  assert.equal(store.get().length, 0);
});
test("按常用名匹配，保留同名项给人选，不按用途或片段猜测", () => {
  const choices = ["短信平台", "短信平台", "Api Key", "短信平台.api key", "短信", "月度"].map(
    (name, i) => ({
      name,
      id: String(i),
      vault: "工作",
      reference: { sourceId: "a", field: "credential", itemId: String(i), vaultId: "v" },
    }),
  );
  assert.deepEqual(
    matchingSecrets(choices, { service: "短信平台", field: "API KEY" }),
    choices.slice(0, 4),
  );
  assert.deepEqual(matchingSecrets(choices, { service: "其他服务", field: "Key" }), []);
});
