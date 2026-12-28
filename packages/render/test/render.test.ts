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
