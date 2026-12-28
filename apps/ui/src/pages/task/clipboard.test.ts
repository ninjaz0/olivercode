/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { tsv } from "./clipboard.ts";

test("表格粘贴用制表符分列，转义换行、引号和公式前缀，保留数字", () => {
  assert.equal(
    tsv([
      ["名", "金额"],
      ['两"行\n中', "-15.2"],
      ["a\tb", "  =1+2"],
    ]),
    '名\t金额\r\n"两""行\n中"\t-15.2\r\n"a\tb"\t\'  =1+2',
  );
});
