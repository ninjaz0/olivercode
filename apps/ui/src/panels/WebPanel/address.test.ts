/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { previewAddress, webAddress } from "./address.ts";

test("自动预览只用运行中终端报告的有效本机网页，手工打开仍支持普通网页", () => {
  const stopped = { running: false, urls: ["http://127.0.0.1:9999"] };
  const invalid = {
    running: true,
    urls: [
      "file:///example",
      "https://example.com/",
      "http://user@localhost/",
      "javascript:alert(1)",
      "http://localhost.evil/",
    ],
  };
  assert.equal(previewAddress(), undefined);
  assert.equal(previewAddress([stopped, invalid]), undefined);
  assert.equal(
    previewAddress([
      stopped,
      invalid,
      { running: true, urls: ["bad", "localhost:5173/abc", "[::1]:3300"] },
    ]),
    "http://localhost:5173/abc",
  );
  assert.equal(previewAddress([{ running: true, urls: ["[::1]:3300"] }]), "http://[::1]:3300/");
  assert.equal(webAddress("https://example.com"), "https://example.com/");
});

import { searchUrl, validSearch } from "./address.ts";

test("只在手动确认后搜索普通词语，自定义模板不能变更主机或携带凭据", () => {
  const settings = { engine: "custom" as const, custom: "https://search.invalid/?q={q}" };
  assert.equal(
    searchUrl("菜单 latte", settings),
    "https://search.invalid/?q=%E8%8F%9C%E5%8D%95%20latte",
  );
  for (const raw of [
    "javascript:foo",
    "file:///fake",
    "name@site",
    "./local",
    "C:\\fake",
    "localhost:abc",
    "?token=sample",
  ])
    assert.equal(searchUrl(raw, settings), undefined);
  for (const raw of [
    "https://{q}.invalid/",
    "https://user@host/?q={q}",
    "https://host/{q}/{q}",
    "http://host/{q}",
    "https://host/",
  ])
    assert.equal(validSearch(raw), false);
});

import { linkRoute } from "./address.ts";

test("终端和 Markdown 的网址遵循同一设置，登录窗口或没有任务则交给系统", () => {
  const url = "http://127.0.0.1:5000/login?tab=1";
  assert.deepEqual(linkRoute(url, "a", "app"), {
    page: "task",
    taskId: "a",
    panel: "web",
    path: url,
  });
  assert.equal(linkRoute(url, undefined, "app"), undefined);
  assert.equal(linkRoute(url, "a", "system"), undefined);
  assert.equal(linkRoute("mailto:a@example.invalid", "a", "app"), undefined);
});
