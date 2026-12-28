import assert from "node:assert/strict";
import { test } from "node:test";
import { prepare } from "./expressions.ts";
import { typeset } from "./typeset.ts";

test("跳过货币、行内代码、代码块和流式传输中还没写完的公式", () => {
  for (const text of [
    "每杯 $12，另加 $3",
    "$42$",
    "\x60$code$\x60",
    "    $code$",
    "\x60\x60\x60js\n$x$\n\x60\x60\x60",
    "\x60\x60\x60mermaid\ngraph TD\n A-->B",
    "$x",
    "$$\na+b\n",
    "\\$x\\$",
  ]) {
    assert.equal(prepare(text).markdown, text);
  }
  const text = "本月 $a_i$，\\(x^2\\)\n\n$$\n\\sum_{i=1}^n\n\n x_i\n$$";
  assert.deepEqual(
    Object.values(prepare(text).terms).map((x) => x.source),
    ["$a_i$", "\\(x^2\\)", "$$\n\\sum_{i=1}^n\n\n x_i\n$$"],
  );
});
test("本地排版只返回受限 MathML，错误、越界和外部资源退回原文", async () => {
  const render = (content: string) => typeset({ kind: "tex", content, block: true, dark: false });
  const result = await render("\\frac{a}{b}+\\sum_{i=1}^n x_i");
  assert.ok("math" in result);
  assert.match(JSON.stringify(result), /mfrac/);
  for (const s of [
    "\\bogus",
    "\\href{file:///etc/hosts}{a}",
    "\\includegraphics{https://example.invalid}",
    "x".repeat(2049),
  ])
    await assert.rejects(render(s));
});
test("流程图拒绝点击动作和外链，不包含网络字体", async () => {
  const render = (content: string) =>
    typeset({ kind: "mermaid", content, block: true, dark: true });
  const result = await render("flowchart LR\n A[选表] --> B{核对}\n B -->|一致| C[入账]");
  assert.ok("svg" in result);
  assert.match(result.svg, /入账/);
  assert.doesNotMatch(result.svg, /googleapis|@import|href=|<script/);
  for (const s of [
    "graph TD\n A --> B\n click A 'x'",
    "graph TD\nA[<b>] --> B",
    "flowchart TD\nA --> B\nstyle A fill:red",
    "garbage",
  ])
    await assert.rejects(render(s));
});
