/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { type AppClient, AppSettings } from "@olivercode/contracts";
import { speechMock } from "../mock/speech.ts";
import { voiceText } from "../pages/settings/voice/text.ts";
import type { Input } from "./VoiceCapture.ts";
import { record, type State, vocabularyFor } from "./VoiceSession.ts";

function setup(override: Partial<Parameters<typeof record>[0]> = {}) {
  const speech = speechMock();
  const output: string[] = [],
    errors: unknown[] = [],
    updates: State[] = [];
  let input: Input | undefined;
  let closed = 0;
  const session = record({
    settings: AppSettings.parse({}).voice,
    meterOnly: false,
    speech,
    async open(options) {
      input = options;
      return {
        close() {
          closed++;
        },
        async flush() {},
      };
    },
    update: (state) => updates.push(state),
    complete: (text) => output.push(text),
    failed: (error) => errors.push(error),
    ...override,
  });
  return {
    session,
    speech,
    output,
    errors,
    updates,
    input: () => {
      assert.ok(input);
      return input;
    },
    closed: () => closed,
  };
}

test("文件夹词放在通用词前面，兼容 Windows 中文、扩展路径和不同大小写", () => {
  const voice = AppSettings.parse({
    voice: {
      words: ["OliverCode", "产品名"],
      folderWords: { "C:/资料 目录/一个/": ["作品名", "产品名"], "C:/别的": ["无关"] },
    },
  }).voice;
  assert.deepEqual(vocabularyFor(voice, "\\\\?\\c:\\资料 目录\\一个"), [
    "作品名",
    "产品名",
    "OliverCode",
  ]);
  assert.deepEqual(vocabularyFor(voice), ["OliverCode", "产品名"]);
});

test("等待所有语音包，按顺序送到本机，临时结果不进草稿，说完只写一次", async () => {
  const t = setup();
  await tick();
  for (let i = 0; i < 5; i++) t.input().audio(Int16Array.of(512).buffer);
  await tick();
  assert.ok(t.updates.at(-1)?.partial);
  assert.equal(t.output.length, 0);
  await Promise.all([t.session.finish(), t.session.finish()]);
  assert.deepEqual(t.output, [voiceText.demo]);
  assert.deepEqual(t.errors, []);
  assert.equal(t.closed(), 1);
});

test("静音和试麦克风都不产生文字，试麦克风不启动识别", async () => {
  for (const meterOnly of [false, true]) {
    const speech = speechMock();
    if (meterOnly)
      speech.start = async () => {
        throw new Error("unexpected");
      };
    const t = setup({ speech, meterOnly });
    await tick();
    t.input().audio(Int16Array.of(meterOnly ? 1234 : 0).buffer);
    await t.session.finish();
    assert.deepEqual(t.output, [""]);
    assert.deepEqual(t.errors, []);
  }
});

test("取消后迟到的设备、最终结果和断开事件都不能改草稿", async () => {
  const pending = Promise.withResolvers<void>();
  let closed = false;
  const first = setup({
    async open() {
      await pending.promise;
      return {
        close() {
          closed = true;
        },
        async flush() {},
      };
    },
  });
  first.session.cancel();
  pending.resolve();
  await tick();
  assert.ok(closed);
  const speech = speechMock();
  const delayed = Promise.withResolvers<{ text: string }>();
  speech.finish = () => delayed.promise;
  const t = setup({ speech });
  await tick();
  const wait = t.session.finish();
  await tick();
  t.session.cancel();
  delayed.resolve({ text: "不应该写入" });
  t.input().failed(new Error("unplugged"));
  await wait;
  assert.deepEqual(t.output, []);
  assert.deepEqual(t.errors, []);
  assert.equal(t.closed(), 1);
});

test("设备被拔掉和识别失败都能关闭本次会话，允许下一次开始", async () => {
  for (const mode of ["unplugged", "failed"]) {
    const speech = speechMock();
    speech.push = async () => {
      throw new Error("failed");
    };
    const t = setup({ speech });
    await tick();
    if (mode === "unplugged") t.input().failed(new Error(mode));
    else t.input().audio(Int16Array.of(512).buffer);
    await tick();
    assert.deepEqual(t.errors, [new Error(mode)]);
    assert.ok(t.input().signal.aborted);
    await speech.start({ sessionId: "again", language: "auto", words: [] });
    await speech.cancel({ sessionId: "again" });
  }
});

test("5 分钟到上限仍送完最后一个包，自动结束一次", async () => {
  let bytes = 0,
    count = 0;
  const speech: AppClient["speech"] = {
    ...speechMock(),
    async push({ pcm, seq }) {
      assert.equal(seq, count++);
      bytes += Buffer.byteLength(pcm, "base64");
      return { ok: true };
    },
    async finish() {
      return { text: "说完了" };
    },
  };
  const t = setup({ speech });
  await tick();
  for (let i = 0; i < 301; i++) t.input().audio(new ArrayBuffer(32000));
  await tick();
  assert.equal(count, 300);
  assert.equal(bytes, 32000 * 300);
  assert.equal(t.updates.at(-1)?.seconds, 300);
  assert.deepEqual(t.output, ["说完了"]);
  assert.equal(t.closed(), 1);
});

test("等待设备授权期间不占用识别服务，拒绝授权不发送语音包", async () => {
  const speech = speechMock();
  let starts = 0;
  speech.start = async () => {
    starts++;
    return { ok: true };
  };
  const t = setup({
    speech,
    async open() {
      throw new Error("denied");
    },
  });
  await tick();
  assert.equal(starts, 0);
  assert.deepEqual(t.errors, [new Error("denied")]);
  assert.deepEqual(t.output, []);
});

test("整理出错、超时、主动跳过和迟到的回复都保留这次听写原文，只回填一次", async () => {
  for (const kind of ["error", "timeout", "skip"]) {
    const wait = Promise.withResolvers<string>();
    const pending = Promise.withResolvers<void>();
    const t = setup({
      timeout: kind === "timeout" ? 5 : 5000,
      format: async () => {
        pending.resolve();
        if (kind === "error") throw new Error("failed");
        return wait.promise;
      },
    });
    await tick();
    t.input().audio(Int16Array.of(1024).buffer);
    const done = t.session.finish();
    await pending.promise;
    assert.equal(t.updates.at(-1)?.phase, "formatting");
    if (kind === "skip") t.session.skip();
    await done;
    wait.resolve("迟到的文本");
    await tick();
    assert.deepEqual(t.output, [voiceText.demo]);
    assert.deepEqual(t.errors, []);
  }
});
test("整理成功同时交还可恢复的原文，取消则不回填", async () => {
  const texts: string[] = [];
  const t = setup({
    format: async () => "整理结果",
    complete(text, _, original) {
      texts.push(text, original ?? "");
    },
  });
  await tick();
  t.input().audio(Int16Array.of(2000).buffer);
  await t.session.finish();
  assert.deepEqual(texts, ["整理结果", voiceText.demo]);
  const next = setup({
    format: async () => {
      next.session.cancel();
      return "丢弃";
    },
  });
  await tick();
  next.input().audio(Int16Array.of(2000).buffer);
  await next.session.finish();
  assert.deepEqual(next.output, []);
});
test("十秒试录完全在内存，自动截断，在线设置下也不调用识别或上传", async () => {
  const speech = speechMock();
  speech.prepareOnline = async () => assert.fail();
  speech.start = async () => assert.fail();
  let frames: ArrayBuffer[] = [];
  const t = setup({
    speech,
    meterOnly: true,
    settings: AppSettings.parse({ voice: { destination: "openai" } }).voice,
    preview: (data) => {
      frames = data;
    },
  });
  await tick();
  for (let i = 0; i < 51; i++) t.input().audio(new ArrayBuffer(6400));
  await tick();
  assert.equal(
    frames.reduce((n, b) => n + b.byteLength, 0),
    320000,
  );
  assert.equal(t.closed(), 1);
  assert.deepEqual(t.errors, []);
});
test("没有同意在线识别时不打开录音设备", async () => {
  const t = setup({
    settings: AppSettings.parse({ voice: { destination: "elevenlabs" } }).voice,
    open: async () => assert.fail(),
  });
  await tick();
  assert.equal(t.errors.length, 1);
  assert.match(String(t.errors[0]), /voice_key/);
});
