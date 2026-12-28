import assert from "node:assert/strict";
import { test } from "node:test";
import { Entry } from "@olivercode/contracts";
import { createRenderTool, renderMessage, visualPage } from "../src/index.ts";

const info = { title: "销量", alt: "拿铁最多" };
const bars = { ...info, kind: "bars", items: [{ label: "拿铁", value: 412 }] };
test("工具只发当前轮的无源数据和可检索文字", async () => {
  let count = 0;
  const tool = createRenderTool(async (body) => {
    const entry = Entry.parse({ ...body, entryId: "1", taskId: "2", turnId: "3", at: 0 });
    assert.equal(entry.kind, "message");
    assert.deepEqual(entry.visual, bars);
    assert.match(entry.text, /拿铁\t412/);
    count++;
  });
  await tool.handler(bars);
  for (const bad of [
    { ...bars, taskId: "other" },
    { ...bars, alt: "" },
    { ...bars, items: Array(25).fill(bars.items[0]) },
    { ...bars, items: [{ label: "x", value: Infinity }] },
  ]) {
    await assert.rejects(tool.handler(bad), { code: "invalid_visual" });
  }
  assert.equal(count, 1);
});
test("严格表格只解析文本和行列，不将提交的 HTML 带到预览页", () => {
  const source = {
    kind: "html",
    ...info,
    html: " <table> <thead><tr><th>品名</th><th>数量</th></tr></thead> <tbody><tr><td>拿铁 &amp; &lt;img&gt;</td><td>00042</td></tr></tbody></table>",
  };
  const { visual } = renderMessage(source);
  assert.equal(visual.kind, "table");
  assert.deepEqual(visual.rows[1], ["拿铁 & <img>", "00042"]);
  const page = visualPage({ ...visual, title: "</title><script>x</script>" }, true);
  assert.match(page, /default-src 'none'/);
  assert.doesNotMatch(page, /<script|<img|<iframe|\shref=|\ssrc=/i);
  for (const html of [
    "<img>",
    "<table onclick='x'></table>",
    `${source.html}<svg/>`,
    "<table><tr><td><a>x</a></td></tr></table>",
    "<table><tr><td></td>",
    "<table/>",
    "x".repeat(17000),
  ]) {
    assert.throws(() => renderMessage({ ...source, html }), { code: "invalid_visual" });
  }
});

test("负数、常数折线、扇区占比和有分支的流程同时提供可搜索的文字", () => {
  const pairs = [
    { label: "一月", value: -12 },
    { label: "二月", value: 18 },
  ];
  for (const items of [pairs, pairs.map((p) => ({ ...p, value: 0 }))]) {
    const { visual, text } = renderMessage({ ...info, kind: "line", items });
    const page = visualPage(visual, false);
    assert.match(page, /<polyline/u);
    assert.doesNotMatch(page, /NaN|Infinity/);
    assert.match(text, /二月/);
  }
  const pie = {
    ...info,
    kind: "pie",
    items: [
      { label: "到店", value: 1 },
      { label: "外送", value: 3 },
    ],
  };
  assert.match(visualPage(renderMessage(pie).visual, true), /75\.0%/);
  const branch = {
    ...info,
    kind: "flow",
    steps: ["付款", "确认", "退货"],
    links: [
      { from: 1, to: 2 },
      { from: 1, to: 3, label: "已取消" },
    ],
  };
  assert.match(renderMessage(branch).text, /已取消 → 3/);
  assert.match(visualPage(renderMessage(branch).visual, false), /3 · 退货/);
  assert.match(renderMessage({ ...branch, links: undefined }).text, /付款\t→ 2/);
  for (const spec of [
    { ...pie, items: pairs },
    { ...pie, items: [{ label: "零", value: 0 }] },
    { ...branch, links: [{ from: 1, to: 4 }] },
    { ...branch, links: [{ from: 1, to: 1 }] },
    { ...info, kind: "line", items: pairs.slice(1) },
    { ...info, kind: "line", items: Array(121).fill(pairs[0]) },
  ])
    assert.throws(() => renderMessage(spec), { code: "invalid_visual" });
});

test("一页简报仅保存允许的结构，纯文字转义，禁止外部资源、脚本和无界嵌套", () => {
  const page = {
    ...info,
    kind: "page",
    html: '<section class="grid"><div class="card"><h2>周报</h2><p>净增 <strong>9%</strong></p></div></section><details><summary>明细</summary> &lt;img src=&quot;X&quot;&gt; </details>',
  };
  const { text, visual } = renderMessage(page);
  assert.equal(visual.kind, "page");
  assert.ok(!("html" in visual));
  assert.match(text, /净增 9%/);
  assert.doesNotMatch(text, /<section/);
  const doc = visualPage(visual, true);
  assert.match(doc, /<details><summary>明细/);
  assert.match(doc, /connect-src 'none'/);
  assert.doesNotMatch(doc, /<script|<img|<iframe|<a\b|<link|<object/i);
  assert.throws(() => visualPage({ ...visual, tokens: [{ tag: "script" as "p" }] }, true));
  for (const html of [
    "<script>alert(1)</script>",
    '<img src="x">',
    '<a href="y">明细</a>',
    '<link rel="stylesheet">',
    '<div onclick="x">点我</div>',
    '<div style="color:red">红</div>',
    '<div class="card" id="x">你好</div>',
    '<style>@import "x"</style>',
    "<iframe></iframe>",
    "<p>缺少结尾",
    "<svg></svg>",
    "<div> </div>",
    `${"<div>".repeat(21)}过深${"</div>".repeat(21)}`,
    `${"<br>".repeat(1200)}过多`,
    "字".repeat(32769),
  ])
    assert.throws(() => renderMessage({ ...page, html }), { code: "invalid_visual" });
});
