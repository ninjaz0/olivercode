import assert from "node:assert/strict";
import test from "node:test";
import { allowMicrophone, permissionState } from "../src/permission.ts";

test("只给自己窗口的主文档单独的音频权限，拒绝预览、子帧、伪装来源、相机与桌面", () => {
  const main = {},
    preview = {};
  const home = "olivercode://app/index.html",
    origin = "olivercode://app/";
  const frame = { requestingUrl: home, isMainFrame: true, securityOrigin: origin };
  const allow = (details: Partial<typeof frame & { embeddingOrigin: string }>, media?: string[]) =>
    allowMicrophone(main, main, home, home, "media", { ...frame, ...details }, media);
  assert.ok(allow({}, ["audio"]));
  for (const page of [preview, null])
    assert.ok(!allowMicrophone(main, page, home, home, "media", frame, ["audio"]));
  for (const name of ["clipboard-read", "display-capture", "geolocation", "fullscreen", "unknown"])
    assert.ok(!allowMicrophone(main, main, home, home, name, frame, ["audio"]));
  for (const url of [
    `${home}?x`,
    `${home}#x`,
    "olivercode://app.evil/index.html",
    "olivercode://app/",
    "https://example.com/",
    "about:blank",
  ]) {
    assert.ok(!allow({ requestingUrl: url }, ["audio"]));
    assert.ok(!allowMicrophone(main, main, home, url, "media", frame, ["audio"]));
  }
  for (const media of [undefined, [], ["audio", "video"], ["video"], ["unknown"]])
    assert.ok(!allow({}, media));
  for (const wrong of [
    "https://example.com/",
    "olivercode://app.evil/",
    "olivercode://app:80/",
    "null",
    "",
  ]) {
    assert.ok(!allow({ securityOrigin: wrong }, ["audio"]));
    assert.ok(!allowMicrophone(main, main, home, home, "media", frame, ["audio"], wrong));
  }
  assert.ok(!allow({ isMainFrame: false }, ["audio"]));
  assert.ok(!allow({ embeddingOrigin: origin }, ["audio"]));
});

test("读取不弹窗，Windows 禁用和 Mac 受限均拒绝，只对 Mac 未决定状态询问", async () => {
  let asks = 0;
  const ask = async () => {
    asks++;
    return true;
  };
  for (const platform of ["win32", "darwin"]) {
    assert.equal(await permissionState(platform, false, () => "not-determined", ask), "undecided");
    assert.equal(await permissionState(platform, true, () => "granted", ask), "granted");
    for (const denied of ["restricted", "denied"])
      assert.equal(await permissionState(platform, true, () => denied, ask), "denied");
  }
  assert.equal(await permissionState("win32", true, () => "unknown", ask), "undecided");
  assert.equal(await permissionState("linux", true, () => "unknown", ask), "missing");
  assert.equal(asks, 0);
  assert.equal(await permissionState("darwin", true, () => "not-determined", ask), "granted");
  assert.equal(asks, 1);
});
