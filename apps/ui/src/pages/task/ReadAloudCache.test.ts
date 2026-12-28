/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { clipCache } from "./ReadAloudCache.ts";

test("朗读缓存受字节和段数双重限制，先淘汰最久没听的，可以主动清空", () => {
  const clips = clipCache(100);
  const a = new ArrayBuffer(40);
  clips.put("a", a);
  clips.put("b", a);
  assert.equal(clips.get("a"), a);
  clips.put("c", a);
  assert.equal(clips.get("b"), undefined);
  assert.equal(clips.get("a"), a);
  clips.put("too big", new ArrayBuffer(101));
  assert.equal(clips.get("too big"), undefined);
  for (let i = 0; i < 33; i++) clips.put(String(i), new ArrayBuffer(1));
  assert.equal(clips.get("0"), undefined);
  assert.ok(clips.get("32"));
  clips.clear();
  assert.equal(clips.get("32"), undefined);
});
