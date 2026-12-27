import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { type Cell, type DiffSource, type Row, visiblePath } from "../display.ts";

const file: DiffSource = { path: "页面.JS", layout: "unified" };
function line(row: Row | undefined) {
  assert.ok(row && !("gap" in row));
  return row;
}
function content(cell?: Cell) {
  return cell?.tokens.map((t) => t.text).join("");
}

test("合并保留两边行号，并排对齐不等长的增删，后台高亮改动的字", () => {
  const source = { ...file, before: "const a=23;\r\nold\r\nend", after: "const a=24;\nend" };
  const { rows } = compare(source);
  assert.equal(rows.length, 4);
  assert.equal(line(rows[0]).before?.number, 1);
  assert.equal(line(rows[2]).after?.tokens.find((t) => t.changed)?.text, "4");
  assert.equal(line(rows[2]).after?.tokens.find((t) => t.style === "kw")?.text, "const");
  assert.equal(line(rows[3]).oldNumber, 3);
  assert.equal(line(rows[3]).after?.number, 2);
  const split = compare({ ...source, layout: "split" }).rows;
  assert.equal(split.length, 3);
  assert.equal(content(line(split[0]).before), "const a=23;");
  assert.equal(content(line(split[0]).after), "const a=24;");
  assert.equal(line(split[1]).after, undefined);
});

test("空文件、删除、末尾换行和不看空格都保留文件原文", () => {
  assert.equal(compare({ ...file, after: "" }).rows.length, 0);
  assert.equal(content(line(compare({ ...file, before: "a\r\n" }).rows[0]).before), "a");
  assert.equal(
    line(compare({ ...file, before: "a", after: "a\n" }).rows[0]).before?.noNewline,
    true,
  );
  const source = { ...file, before: " \ta +b\r\n", after: "a+b\n", ignoreWhitespace: true };
  assert.deepEqual(compare(source).rows, [{ gap: 1, id: 0 }]);
  assert.equal(
    content(line(compare({ ...source, layout: "split" }, { expanded: [0] }).rows[0]).before),
    " \ta +b",
  );
});

test("隐藏方向符和文件名里的控制字符可见，文件内容不作为 HTML", () => {
  const html = '<img src="x" onerror="x()">\u202Etxt\u2069';
  assert.equal(
    content(line(compare({ ...file, path: "a.html", after: html }).rows[0]).after),
    '<img src="x" onerror="x()">⟦U+202E⟧txt⟦U+2069⟧',
  );
  assert.equal(
    visiblePath("a\u061C\u200F\u2066\r\n.js"),
    "a⟦U+061C⟧⟦U+200F⟧⟦U+2066⟧⟦U+000D⟧⟦U+000A⟧.js",
  );
});

test("五万行按需展开、定位搜索、翻到末页和取末尾", () => {
  const before = Array.from({ length: 50_000 }, (_, i) => `item-${i}`).join("\n");
  const source = { ...file, before, after: before.replace("item-20000\n", "changed\n") };
  const { rows } = compare(source);
  assert.deepEqual(rows[0], { id: 0, gap: 19997 });
  assert.equal(rows.length, 10);
  assert.equal(compare(source, { expanded: [0] }).rows.length, 96);
  const search = compare({ ...source, search: "ITEM-40000" });
  assert.equal(search.matches, 1);
  assert.equal(line(search.rows[4]).after?.tokens[0]?.match, true);
  const all = compare({ ...file, after: before }, { page: 9999 });
  assert.equal(line(all.rows.at(-1)).after?.number, 50_000);
  const tail = compare({ ...file, after: before, tail: 6 });
  assert.equal(tail.rows.length, 6);
  assert.equal(line(tail.rows[0]).after?.number, 49_995);
});

test("单行 1 MiB 不返回大块文本，先展示不同的部分，可查看含方向符的另一段", () => {
  const prefix = `\u2067${"x".repeat(1024 * 1024)}`;
  const input = { ...file, before: `${prefix}A`, after: `${prefix}B`, layout: "split" as const };
  const row = line(compare(input).rows[0]);
  assert.ok((content(row.before)?.length ?? 0) < 1000);
  assert.equal(row.after?.controls, true);
  assert.equal(row.after?.tokens.find((t) => t.changed)?.text, "B");
  assert.ok(
    content(line(compare(input, { pieces: { after1: 0 } }).rows[0]).after)?.startsWith("⟦U+2067⟧"),
  );
});

test("密集空行超出显示预算会明确报告，避免把内容误报为空文件", () => {
  const huge = compare({ ...file, after: "\n".repeat(300_001) });
  assert.ok(huge.tooLarge);
  assert.equal(huge.rows.length, 0);
});
