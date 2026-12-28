import assert from "node:assert/strict";
import test from "node:test";
import { AppearanceAsset, AppSettings, ShortcutFile, ThemeFile } from "../src/index.ts";

test("旧设置不要求外观字段，资源只按编号引用，两个平台可以分别解除按键", () => {
  const old = AppSettings.parse({ codeFont: "Consolas", notify: { sound: true } });
  assert.equal(old.codeFont, "Consolas");
  assert.equal(old.appearance, undefined);
  const shortcuts = { mac: { new: null }, win: { new: "Ctrl+M" } };
  assert.deepEqual(AppSettings.parse({ ...old, shortcuts }).shortcuts, shortcuts);
  for (const bad of [
    { appearance: { picture: "../bad" } },
    { appearance: { css: "body{}" } },
    { sounds: { volume: 101 } },
    { shortcuts: { win: { new: "x".repeat(65) } } },
  ])
    assert.equal(AppSettings.safeParse(bad).success, false);
  assert.equal(
    ShortcutFile.safeParse({ version: 1, platform: "mac", bindings: shortcuts.mac }).success,
    true,
  );
});
test("主题只收六位色值和已知键，不认识的属性、过长样式和非图片数据不入库", () => {
  const theme = {
    version: 1,
    mode: "dark",
    name: "样例",
    background: "#121212",
    foreground: "#eeeeee",
    accent: "#99aaff",
  };
  assert.deepEqual(ThemeFile.parse(theme), theme);
  for (const bad of [
    { accent: "url(file)" },
    { syntax: { unknown: "#ffffff" } },
    { css: "" },
    { name: "\u202e路径" },
  ])
    assert.equal(ThemeFile.safeParse({ ...theme, ...bad }).success, false);
  for (const bad of [
    { kind: "picture", value: "YWJj" },
    { kind: "css", value: "a".repeat(8193) },
  ])
    assert.equal(AppearanceAsset.safeParse(bad).success, false);
});
