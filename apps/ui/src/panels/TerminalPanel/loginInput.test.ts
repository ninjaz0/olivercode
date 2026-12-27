/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { loginCode, loginLinks, loginUrl, pasteText } from "./loginInput.ts";

test("只把可安全交给系统浏览器的网址识别为登录链接", () => {
  for (const bad of [
    "file:///test",
    "data:text/plain,hello",
    "javascript:void(0)",
    "other://example.invalid",
    "https://user:pass@example.invalid",
    "https://example.invalid/\rnext",
    "https://example.invalid/\u202eabc",
    "https://example.invalid/\\path",
    "https://",
    `https://example.invalid/${"a".repeat(8200)}`,
  ])
    assert.equal(loginUrl(bad), undefined);
  const url = "https://example.invalid/authorize?scope=read%20write&state=sample-1#callback";
  assert.equal(loginUrl(url), url);
  assert.equal(loginUrl("http://127.0.0.1:4000"), "http://127.0.0.1:4000/");
});

test("长网址换行、中文宽字符和多个链接都按终端的实际单元格定位", () => {
  const url = "https://example.invalid/authorize?state=example&v=1";
  const cols = 24;
  const cells = ["点", "", "击", "", " ", ...url, "。"];
  const lines = [
    cells.slice(0, cols),
    cells.slice(cols, cols * 2),
    cells.slice(cols * 2),
    [..."http://a.cn http://b.cn"],
  ];
  const buffer = {
    getLine(i: number) {
      const row = lines[i];
      if (!row) return;
      return {
        isWrapped: i === 1 || i === 2,
        getCell(x: number) {
          const c = row[x] ?? " ";
          return {
            getChars: () => c,
            getWidth: () => (c === "" ? 0 : c === "点" || c === "击" ? 2 : 1),
          };
        },
      };
    },
  };
  for (const line of [1, 2, 3]) {
    assert.deepEqual(loginLinks(buffer, cols, line), [
      { text: url, range: { start: { x: 6, y: 1 }, end: { x: url.length + 5 - 2 * cols, y: 3 } } },
    ]);
  }
  assert.deepEqual(
    loginLinks(buffer, cols, 4).map((l) => l.text),
    ["http://a.cn", "http://b.cn"],
  );
  assert.deepEqual(loginLinks(buffer, cols, 5), []);
});

test("登录验证码不自动回车或显示多行文本，普通终端仍保留换行确认", () => {
  assert.equal(loginCode("  sample-code\r\n"), "sample-code");
  assert.equal(loginCode("a\x00b\u202ec"), "abc");
  for (const split of ["\r", "\r\n", "\t", "\u2028", "\u0085"]) {
    assert.equal(loginCode(`sample${split}other`), undefined);
  }
  assert.equal(pasteText("first\r\nsecond\u2028third"), "first\nsecond\nthird");
});
