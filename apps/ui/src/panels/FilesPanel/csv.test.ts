/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { csv } from "./csv.ts";
import { cell, page, rangeOf } from "./grid.ts";

test("分隔声明、转义双引号和引号内换行，跨屏引用保留长编号", () => {
  const raw = '"sep=;"\r\n"甲;乙";"两行\r\n""原文""";001234567890123456789\r\n';
  const table = csv(Buffer.from(raw + "x;01;03\n".repeat(300000), "utf16le"), "样例.csv");
  assert.equal(table.summary.rows, 300001);
  assert.deepEqual(table.row(0), ["甲;乙", '两行\r\n"原文"', "001234567890123456789"]);
  const rows = page(table, rangeOf(cell("B1"), cell("C500")), true).rows;
  assert.equal(rows.length, 500);
  assert.deepEqual(rows.at(-1), ["01", "03"]);
  assert.deepEqual(table.row(300000), ["x", "01", "03"]);
  assert.deepEqual(csv(Buffer.from("d6d0cec4093031", "hex"), "表.tsv").row(0), ["中文", "01"]);
  assert.throws(() => csv(Buffer.from('"oops'), "a.csv"));
});
