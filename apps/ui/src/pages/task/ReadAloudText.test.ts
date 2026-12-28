/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { phrases, prose } from "./ReadAloudText.ts";
import { localChinese } from "./ReadAloudVoices.ts";

test("正文保留链接标题，不念代码块、网址和引用定义", () => {
  const markdown = [
    "结果见[说明](https://example.org/a(b))。",
    "> ~~~ts",
    "> alert(0)",
    "> ~~~",
    "    hidden();",
    "[参考]: https://example.org/",
    "请打开 https://x.co/任务，接着看。",
    "<https://example.cn> www.a.com 其他.net/path",
    "详情[在这里][参考]。",
    "最后一段",
    "````html",
    "```",
    "<iframe>",
    "不完整的代码",
  ].join("\r\n");
  const body = prose(markdown);
  assert.match(body, /结果见说明。/);
  assert.match(body, /接着看。/);
  assert.match(body, /详情在这里。 最后一段$/);
  assert.doesNotMatch(body, /alert|\.org|hidden|https|www|\.cn|iframe|任务|代码/);
  assert.equal(prose("```ts\nconst a=1;\n```\nhttps://example.cn"), "");
});

test("长句分段没有截断 Unicode 或重排文字", () => {
  const text = "语音试读。Hello, world! 🧭".repeat(200);
  const split = phrases(text);
  assert.equal(split.join(""), text);
  assert.ok(split.every((part) => part.length <= 101 && part.isWellFormed()));
});

test("拒绝联网中文声音和本地其他语言", () => {
  const voice = (lang: string, localService: boolean) => ({
    lang,
    localService,
    name: "示例",
    default: true,
    voiceURI: "demo",
  });
  assert.ok(localChinese(voice("zh-CN", true)));
  assert.ok(localChinese(voice("cmn_Hans", true)));
  assert.ok(!localChinese(voice("zh-CN", false)));
  assert.ok(!localChinese(voice("en-US", true)));
});

test("系统没有逐字事件时也能按句更新，跳过本地和数字网址", () => {
  assert.deepEqual(phrases("做完了。要打开吗？"), ["做完了。", "要打开吗？"]);
  assert.equal(prose("看 127.0.0.1:5173/demo 和 localhost:3000/home 就好。"), "看 和 就好。");
});
