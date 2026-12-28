/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { createMockClient } from "../mock/client.ts";
import { readResources, storeAsset } from "./assets.ts";
import { fixedPitch } from "./fonts.ts";
import { imageSize } from "./picture.ts";

test("保存失败只丢弃新资源，换图以后仍能显示新图，旧资源回收", async () => {
  const client = createMockClient();
  const old = await client.appearance.put({ kind: "picture", value: "/9j/" });
  const data = { kind: "picture", value: "/9j/AA==" } as const;
  let next = "";
  assert.equal(
    await storeAsset(
      client,
      data,
      async (id) => {
        next = id;
        return false;
      },
      old.id,
    ),
    false,
  );
  assert.equal(await client.appearance.get({ id: next }), null);
  assert.ok(await client.appearance.get(old));
  await storeAsset(client, data, async () => true, old.id);
  assert.equal(await client.appearance.get(old), null);
  const assets = await readResources(client, { picture: next });
  assert.equal(assets.picture?.data, "data:image/jpeg;base64,/9j/AA==");
  assert.equal((await readResources(client, {}, assets)).picture, undefined);
});
test("像素炸弹和错误类型在解码前被拒绝", () => {
  const png = new ArrayBuffer(24),
    view = new DataView(png);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, 6000);
  view.setUint32(20, 4000);
  assert.deepEqual(imageSize(png), { width: 6000, height: 4000 });
  view.setUint32(20, 5000);
  assert.throws(() => imageSize(png));
  assert.throws(() => imageSize(new ArrayBuffer(100)));
});
test("终端排除比例字体、缺字和粗斜体宽度发生变化的字体", () => {
  assert.ok(fixedPitch(() => 15));
  assert.ok(!fixedPitch(() => 0));
  assert.ok(!fixedPitch((t) => (t === "i" ? 5 : 15)));
  assert.ok(!fixedPitch((_, style) => (style.includes("600") ? 16 : 15)));
});
