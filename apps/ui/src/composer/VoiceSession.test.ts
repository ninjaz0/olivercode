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
