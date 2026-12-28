/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "./markdown.ts";
import { Session } from "./session.ts";

test("一个请求超时终止整条线程，连同后续的排队请求一起拒绝", async () => {
  let stopped = 0;
  const worker = {
    terminate() {
      stopped++;
    },
    postMessage() {},
  };
  const session = new Session<string, string>(worker as unknown as Worker);
  const waiting = Array.from({ length: 8 }, (_, i) => session.request("open", i ? 5000 : 10));
  await assert.rejects(session.request("more"), /busy/);
  const results = await Promise.allSettled(waiting);
  assert.ok(results.every((r) => r.status === "rejected"));
  session.stop();
  assert.equal(stopped, 1);
  await assert.rejects(session.request("late"), /busy/);
});
test("Markdown 文件只保留可见文本和已知格式，移除外部 URL、元素和属性", () => {
  const out = JSON.stringify(
    parseMarkdown(
      "# 账本\n\n[打开](https://example.invalid/)\n\n![图](file:///not-here)\n\n<script>hidden()</script>\n\n$x_i$",
    ),
  );
  assert.match(out, /账本/);
  assert.match(out, /x_i/);
  assert.doesNotMatch(out, /example.invalid|not-here|<script>|hidden\(/);
  assert.throws(() => parseMarkdown("x".repeat(262145)), /limit/);
});
