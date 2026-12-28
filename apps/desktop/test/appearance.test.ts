import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createAppearance } from "@olivercode/appearance/storage";
import { AppSettings } from "@olivercode/contracts";
import { prepareAppearance, windowColors } from "../src/appearance.ts";
import { atomic, createSettings } from "../src/storage.ts";

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-look-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
test("启动按住 Shift、设置文件关闭和连续两次启动失败在渲染前停用样式，成功启动清零", async (t) => {
  const dir = await temp(t);
  const file = join(dir, "settings.json");
  const enable = () => writeFile(file, JSON.stringify({ cssEnabled: true, other: 42 }));
  const read = async () => JSON.parse(await readFile(file, "utf8"));
  const launch = (hold = false) => prepareAppearance(dir, async () => hold);
  await enable();
  await launch(true);
  assert.deepEqual(await read(), { cssEnabled: false, other: 42 });
  await launch();
  assert.equal((await read()).cssEnabled, false);
  await enable();
  await launch();
  await (await launch()).healthy();
  await launch();
  await launch();
  assert.equal((await read()).cssEnabled, true);
  await launch();
  assert.equal((await read()).cssEnabled, false);
});
test("资源按内容去重，仍在用的不能删，损坏后回退并可修复或回收", async (t) => {
  const root = await temp(t);
  const settings = AppSettings.parse({});
  const service = createAppearance(root, () => settings, atomic);
  const { put, get, release } = service.handlers;
  const data = { kind: "picture", value: "/9j/" } as const;
  const ref = await put(data);
  assert.deepEqual(await put(data), ref);
  settings.appearance = { picture: ref.id };
  await release(ref);
  assert.deepEqual(await get(ref), data);
  await writeFile(join(root, "appearance", `${ref.id}.json`), '{"kind":"css","value":"bad"}');
  assert.equal(await get(ref), null);
  assert.equal(await get({ id: "../a" }), null);
  await assert.rejects(put({ kind: "css", value: "body{display:none}" }));
  await put(data);
  settings.appearance = {};
  await release(ref);
  assert.deepEqual(await readdir(join(root, "appearance")), []);
  await service.close();
});
test("系统切换不混用深浅配色，缺失的深色文件回退", async () => {
  const settings = AppSettings.parse({ appearance: { light: "pine", dark: "a".repeat(64) } });
  assert.equal((await windowColors(settings, false, async () => null)).canvas, "#e3ebe6");
  assert.equal((await windowColors(settings, true, async () => null)).canvas, "#0e0f11");
});
test("手改损坏的外观配置不清空其他设置，写入仍守合同", async (t) => {
  const root = await temp(t);
  await writeFile(
    join(root, "settings.json"),
    JSON.stringify({
      welcomed: true,
      theme: "dark",
      appearance: { picture: "wrong" },
      cssEnabled: "yes",
      sounds: { volume: 101 },
      shortcuts: { win: { search: 7 } },
    }),
  );
  const { handlers } = await createSettings(root);
  const saved = await handlers.get({});
  assert.equal(saved.welcomed, true);
  assert.equal(saved.theme, "dark");
  assert.equal(saved.cssEnabled, false);
  assert.equal(saved.appearance, undefined);
  assert.equal(saved.sounds, undefined);
  assert.equal(saved.shortcuts, undefined);
  await assert.rejects(handlers.set({ sounds: { volume: 101 } }));
});
test("高级模式一次未完成启动就在下次渲染前停用，文件编号保留", async (t) => {
  const dir = await temp(t),
    file = join(dir, "settings.json");
  const appearance = { styleMode: "advanced", advancedCss: "2".repeat(64) };
  await writeFile(file, JSON.stringify({ cssEnabled: true, appearance }));
  assert.equal((await prepareAppearance(dir, async () => false)).disabled, false);
  assert.equal((await prepareAppearance(dir, async () => false)).disabled, true);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { cssEnabled: false, appearance });
});
