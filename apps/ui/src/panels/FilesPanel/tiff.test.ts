/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { tiff } from "./tiff.ts";

function sample(bytes: number[], width = 3) {
  const tags = [
    [256, width],
    [257, 1],
    [258, 8],
    [259, 32773],
    [262, 1],
    [273, 128],
    [274, 6],
    [279, bytes.length],
  ] as const;
  const raw = Buffer.alloc(128 + bytes.length);
  raw.write("II");
  raw.writeUInt16LE(42, 2);
  raw.writeUInt32LE(8, 4);
  raw.writeUInt16LE(tags.length, 8);
  tags.forEach(([key, value], i) => {
    const start = 10 + i * 12;
    raw.writeUInt16LE(key, start);
    raw.writeUInt16LE(4, start + 2);
    raw.writeUInt32LE(1, start + 4);
    raw.writeUInt32LE(value, start + 8);
  });
  raw.set(bytes, 128);
  return raw;
}
test("TIFF 样张按方向交换宽高，游程越界、截断和超大尺寸都拒绝", () => {
  const { width, height, pixels } = tiff(sample([255, 9, 0, 18]));
  assert.equal(width, 1);
  assert.equal(height, 3);
  assert.deepEqual([...pixels], [9, 9, 9, 255, 9, 9, 9, 255, 18, 18, 18, 255]);
  for (const raw of [sample([252, 9]), sample([2, 8]), sample([254, 9], 40000)])
    assert.throws(() => tiff(raw));
});
