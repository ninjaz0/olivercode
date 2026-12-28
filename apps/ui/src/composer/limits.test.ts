/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { pathPart } from "./attachments.ts";
import { attachment } from "./draft.ts";
import { pasted, problem, shouldAttach, tooLong } from "./limits.ts";
import { words } from "./text.ts";

test("粘贴按 UTF-8 字节、选区和 Unicode 字数判断，强制粘贴不改变发送上限", () => {
  assert.equal(shouldAttach("", 0, 0, "x".repeat(32767), false), false);
  assert.equal(shouldAttach("", 0, 0, "x".repeat(32768), false), true);
  assert.equal(shouldAttach("", 0, 0, "中".repeat(11000), false), true);
  assert.equal(shouldAttach("x".repeat(120000), 0, 1, "新", false), false);
  assert.equal(shouldAttach("x".repeat(120000), 0, 0, "新", false), true);
  assert.equal(shouldAttach("", 0, 0, "x".repeat(120001), true), false);
  assert.equal(tooLong("😀".repeat(120000)), false);
  assert.equal(tooLong("😀".repeat(120001)), true);
  assert.notDeepEqual(pasted("abc"), pasted("abc"));
});
test("附件总数、文件、单图和图片合计指出不同限制", () => {
  const mib = 1024 * 1024;
  const image = (n: number) =>
    attachment({ type: "image", mimeType: "image/png", data: Buffer.alloc(n).toString("base64") });
  const files = Array.from({ length: 100 }, () => pathPart("a", 50 * mib));
  assert.equal(problem(files), undefined);
  assert.equal(problem([...files, pathPart("b")]), words.tooMany);
  assert.equal(problem([pathPart("b", 50 * mib + 1)]), words.bigFile);
  assert.equal(problem([image(10 * mib + 1)]), words.bigImage);
  const batch = Array(8).fill(image(10 * mib));
  assert.equal(problem(batch), undefined);
  assert.equal(problem([...batch, image(1)]), words.bigImages);
});
