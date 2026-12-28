/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { IBuffer } from "@xterm/xterm";
import { draftFor, message } from "../../composer/draft.ts";
import { createMockClient } from "../../mock/client.ts";
import { destination, fileLinks, linkClick } from "./links.ts";
import { findInTerminal, quoteTerminalSelection, quoteText, selectedText } from "./selection.ts";

function buffer(rows: string[], width: number) {
  const cells = rows.map((row) =>
    [...row].flatMap((char) => ((char.codePointAt(0) ?? 0) > 255 ? [char, ""] : [char])),
  );
  return {
    length: cells.length,
    getLine(y: number) {
      const row = cells[y];
      if (!row) return;
      return {
        isWrapped: y > 0,
        translateToString: (_trim: boolean, a = 0, b = width) => row.slice(a, b).join(""),
        getCell(x: number) {
          const char = row[x] ?? " ";
          return {
            getChars: () => char,
            getWidth: () => (char === "" ? 0 : row[x + 1] === "" ? 2 : 1),
          };
        },
      };
    },
  };
}
test("中文、空格、跨行报错路径用单元格坐标，拒绝远端路径、目录外、伪装协议", () => {
  const dir = "D:\\工程";
  const path = "D:\\工程\\示例 1.ts:14:5";
  const text = `报错 ${path}`;
  const rows = buffer([text.slice(0, 8), text.slice(8, 18), text.slice(18)], 12);
  const links = fileLinks(rows, 12, 1, dir);
  assert.equal(links[0]?.text, path);
  assert.equal(links[0]?.range.start.x, 6);
  assert.deepEqual(destination(dir, path), { path: "示例 1.ts", line: 14, column: 5 });
  assert.deepEqual(destination(dir, "./src/中文.js(7,2)"), {
    path: "src/中文.js",
    line: 7,
    column: 2,
  });
  for (const outside of ["../外面.ts", "d:/工程2/文件.ts", "C:/other/a.ts", "/etc/test.ts"])
    assert.deepEqual(destination(dir, outside), { outside: true });
  for (const bad of [
    "file:///tmp/a",
    "ssh://host/app.ts",
    "user@host:lib/a.ts",
    "https://x:y@host",
    "\\\\host\\share\\a.ts",
    "javascript:bad()",
  ])
    assert.equal(destination(dir, bad), undefined);
  assert.equal(destination(dir, "src/a.ts", true), undefined);
  assert.deepEqual(destination(dir, "https://例子.test/甲"), {
    url: new URL("https://例子.test/甲").href,
  });
  const click = { button: 0, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
  assert.ok(linkClick(click, false));
  assert.ok(!linkClick(click, true));
  assert.ok(linkClick({ ...click, metaKey: true, ctrlKey: false }, true));
  assert.ok(!linkClick({ ...click, ctrlKey: false }, false));
});
test("复制保留行内缩进和空行，引用只加到当前草稿，登录窗口没有引用", () => {
  assert.equal(selectedText("第一行   \r\n\r\n  第二行   \r\n"), "第一行\n\n  第二行");
  const raw = `\u202e内容\0\x07\r\n${"🚀".repeat(2500)}`;
  const quote = quoteText({}, raw);
  assert.ok(quote);
  assert.ok(quote.text.startsWith("内容\n"));
  assert.ok(quote.clipped && quote.text.length <= 4000 && quote.text.isWellFormed());
  assert.equal(quoteText({ loginAgentId: "login" }, raw), undefined);
  const client = createMockClient();
  const draft = draftFor(client, "a");
  draft.insert("原有内容");
  const info = {
    terminalId: "id",
    taskId: "a",
    projectDir: "dir",
    running: true,
    urls: [],
    startedAt: 1,
    title: "term",
  };
  quoteTerminalSelection(client, "a", { ...info, loginAgentId: "test" }, "不能引用");
  quoteTerminalSelection(client, "b", info, "不串任务");
  quoteTerminalSelection(client, "a", info, "TOKEN=example-only");
  quoteTerminalSelection(client, "a", info, "Authorization: Bearer example-only");
  assert.equal(draft.get().parts.length, 0);
  quoteTerminalSelection(client, "a", info, "甲\r\n乙");
  assert.equal(message(draft.get()).text, "原有内容\n引用的终端输出\n> 甲\n> 乙");
});
test("查找跨软换行、全角字符、上一处和回绕", () => {
  const rows = buffer(["中前AB", "CD中文"], 6);
  let hit = [-1, -1, 0];
  const term = {
    cols: 6,
    rows: 2,
    select: (x: number, y: number, n: number) => {
      hit = [x, y, n];
    },
    scrollToLine: () => {},
    getSelectionPosition: () => undefined,
  };
  assert.ok(findInTerminal(term, rows as unknown as IBuffer, "abcd"));
  assert.deepEqual(hit, [4, 0, 4]);
  assert.ok(findInTerminal(term, rows as unknown as IBuffer, "中", true));
  assert.deepEqual(hit, [2, 1, 2]);
  assert.equal(findInTerminal(term, rows as unknown as IBuffer, "不存在"), false);
});
