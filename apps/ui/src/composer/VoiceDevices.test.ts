/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, type NativeEnginePort } from "@olivercode/contracts";
import { microphoneQueue } from "./VoiceDevices.ts";
import { organize } from "./VoiceFormat.ts";

test("优先顺序、拔出换下一个、系统默认兜底，权限拒绝立即停止，取消后释放迟到的流", async () => {
  const seen: unknown[] = [];
  let closed = false;
  const track = {
    readyState: "live",
    stop: () => {
      closed = true;
    },
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const next = microphoneQueue("first", ["first", "missing", "second"]);
  async function get(c: MediaStreamConstraints) {
    const id = (c.audio as MediaTrackConstraints).deviceId;
    seen.push(id);
    if (seen.length === 2) throw new DOMException("absent", "NotFoundError");
    return stream;
  }
  await next(get, () => false);
  await next(get, () => false);
  await next(get, () => false);
  await assert.rejects(next(get, () => false));
  assert.deepEqual(seen, [
    { exact: "first" },
    { exact: "missing" },
    { exact: "second" },
    undefined,
  ]);
  let tries = 0;
  await assert.rejects(
    microphoneQueue("first", ["second"])(
      async () => {
        tries++;
        throw new DOMException("denied", "NotAllowedError");
      },
      () => false,
    ),
  );
  assert.equal(tries, 1);
  let ended = false;
  await assert.rejects(
    microphoneQueue()(
      async () => {
        ended = true;
        return stream;
      },
      () => ended,
    ),
  );
  assert.ok(closed);
});
test("只向小活队列发送当前口述，关闭、超长和队列本地回退均不替换用户原文", async () => {
  let count = 0;
  const engine: NativeEnginePort = {
    subscribe: () => () => {},
    request: async (q) => {
      assert.equal(q.type, "generate_text");
      assert.equal(q.purpose, "speech");
      assert.deepEqual(Object.keys(q).sort(), ["input", "purpose", "requestId", "type"]);
      for (const word of ["分三行", "重来", "绿色重来蓝色"]) assert.ok(q.input.includes(word));
      count++;
      return {
        type: "generate_text",
        requestId: q.requestId,
        source: count === 1 ? "local" : "model",
        text: count === 1 ? q.input : "蓝色",
      };
    },
  };
  const prefs = AppSettings.parse({ voice: { instructions: "分三行", correction: "重来" } });
  assert.equal(organize(engine, prefs), undefined);
  prefs.textModels.speech = { mode: "cheap" };
  const format = organize(engine, prefs);
  assert.ok(format);
  assert.equal(await format("长".repeat(4001)), undefined);
  assert.equal(await format("绿色重来蓝色"), undefined);
  assert.equal(await format("绿色重来蓝色"), "蓝色");
  assert.equal(count, 2);
});
