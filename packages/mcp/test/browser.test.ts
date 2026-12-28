import assert from "node:assert/strict";
import test from "node:test";
import { declarations, parseCall } from "../src/tools.ts";

test("浏览器只在提供桌面桥的写入轮次可用，模型不能指定授权范围、代码或任意按键", () => {
  const visible = (access: "write" | "read" | "notify", enabled: boolean) =>
    declarations(access, { browser: enabled }).find((t) => t.name === "browser");
  assert.equal(visible("read", true), undefined);
  assert.equal(visible("notify", true), undefined);
  assert.equal(visible("write", false), undefined);
  assert.equal(visible("write", true)?.inputSchema.type, "object");
  const name = "browser";
  const args = { action: "click", ref: "test.0" };
  const parse = (input: unknown) =>
    parseCall({ name, arguments: input }, "write", { browser: true });
  assert.deepEqual(parse(args), { name, args });
  for (const param of ["taskId", "turnId", "previewId", "script", "key", "origin"])
    assert.equal(parse({ ...args, [param]: "fake" }), undefined);
  assert.equal(parseCall({ name, arguments: args }, "read", { browser: true }), undefined);
  assert.equal(parse({ action: "wait", text: "hi", ms: 6000 }), undefined);
  assert.equal(parse({ action: "eval" }), undefined);
});

import { browserContent } from "../src/browser.ts";

test("拒绝消息使用固定文案，失败时绝不带出页面文字，成功保持不可信标识", () => {
  for (const error of ["denied", "login", "changed", "timeout", "limit", "taken", "failed"]) {
    const response = browserContent({ untrusted: "page_secret", error });
    assert.ok(response.isError && !JSON.stringify(response).includes("page_secret"));
  }
  assert.match(JSON.stringify(browserContent({ untrusted: "x".repeat(20000) })), /untrusted/);
  assert.throws(() => browserContent({ untrusted: "字".repeat(20000) }));
});
