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
