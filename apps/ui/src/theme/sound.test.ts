import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings } from "@olivercode/contracts";
import { createMockClient } from "../mock/client.ts";
import { storeAsset } from "./assets.ts";
import {
  allowed,
  createPlayer,
  decodePcm,
  encodePcm,
  events,
  importSound,
  rate,
  synth,
  tones,
} from "./sound.ts";

test("原生短音独立且不削波，单声道 PCM 长度及采样精度受限", async () => {
  const sizes = new Set<number>();
  for (const name of events) {
    const samples = synth(tones[name]);
    sizes.add(samples.length);
    assert.ok(samples.length < rate);
    assert.ok(samples.every((s) => Number.isFinite(s) && Math.abs(s) < 1));
    const round = decodePcm(encodePcm(samples));
    assert.ok(round.every((s, i) => Math.abs(s - (samples[i] ?? 0)) < 0.0001));
  }
  assert.equal(sizes.size, 3);
  assert.equal(encodePcm(new Float32Array(rate * 3)).length, 192000);
  assert.throws(() => encodePcm(new Float32Array(rate * 3 + 1)));
  assert.throws(() => decodePcm("AA=="));
  await assert.rejects(importSound(new File(["bad"], "bad.mp3")));
  await assert.rejects(importSound(new File([new ArrayBuffer(2 * 1024 * 1024 + 1)], "big.wav")));
});
function setup() {
  let time = 2000;
  const client = createMockClient();
  const prefs = AppSettings.parse({ notify: { system: false, sound: true } });
  const played: number[] = [];
  let stops = 0;
  const player = createPlayer(
    client,
    {
      ready: async () => {},
      play: (_, v) => {
        played.push(v);
        return () => stops++;
      },
    },
    () => time,
  );
  const signal = (event: (typeof events)[number], at = time) =>
    player.notify(
      event,
      at,
      () => prefs,
      () => false,
    );
  return {
    client,
    prefs,
    played,
    player,
    signal,
    advance: (n: number) => {
      time += n;
    },
    stops: () => stops,
  };
}
test("只响铃可用，同类合并，等待和完成互不影响，过期与前台事件被丢弃", async () => {
  const { prefs, signal, advance, played, player, stops } = setup();
  assert.equal(allowed(prefs, "waiting", true), false);
  await Promise.all([signal("finished"), signal("finished"), signal("waiting")]);
  await signal("finished");
  assert.deepEqual(played, [65, 65]);
  prefs.sounds = { volume: 32, foreground: true };
  assert.equal(allowed(prefs, "waiting", true), true);
  advance(1700);
  await signal("finished");
  await signal("failed", 0);
  assert.deepEqual(played, [65, 65, 32]);
  prefs.notify.sound = false;
  player.sync(prefs, false);
  assert.equal(stops(), 2);
  await signal("failed");
  assert.equal(played.length, 3);
});
test("加载中关掉、换声音或失效都不能晚响，失败可以重试", async () => {
  const { client, prefs, signal, advance, played, player } = setup();
  const ref = await client.appearance.put({ kind: "sound", value: encodePcm(synth("bell")) });
  prefs.sounds = { finished: ref.id, volume: 50 };
  const original = client.appearance.get;
  client.appearance.get = async () => null;
  await assert.rejects(player.warm(prefs));
  await assert.rejects(signal("finished"));
  client.appearance.get = original;
  const pending = signal("finished");
  prefs.notify.sound = false;
  await pending;
  prefs.notify.sound = true;
  const next = signal("finished");
  prefs.sounds.finished = "tap";
  await next;
  const late = signal("failed");
  advance(3200);
  await late;
  assert.deepEqual(played, []);
  await signal("finished");
  assert.deepEqual(played, [50]);
  prefs.sounds.finished = "off";
  advance(5000);
  await signal("finished");
  await player.preview("tap", 0);
  assert.equal(played.length, 1);
});
test("多个事件引用同一声音时保留文件，最后一次换掉才回收", async () => {
  const client = createMockClient();
  const asset = { kind: "sound", value: encodePcm(synth("tap")) } as const;
  const { id } = await client.appearance.put(asset);
  await client.settings.set({ sounds: { waiting: id, finished: id } });
  await storeAsset(
    client,
    { kind: "sound", value: encodePcm(synth("bell")) },
    async (value) => {
      await client.settings.set({ sounds: { waiting: id, finished: value } });
      return true;
    },
    id,
  );
  assert.deepEqual(await client.appearance.get({ id }), asset);
  await client.settings.set({ sounds: {} });
  await client.appearance.release({ id });
  assert.equal(await client.appearance.get({ id }), null);
});
test("无输出设备时不崩溃，下一次能继续尝试", async () => {
  const { client, prefs } = setup();
  let broken = true,
    played = false;
  const player = createPlayer(client, {
    ready: async () => {
      if (broken) throw new Error("no output");
    },
    play: () => {
      played = true;
      return () => {};
    },
  });
  await assert.rejects(
    player.notify(
      "finished",
      Date.now(),
      () => prefs,
      () => false,
    ),
  );
  broken = false;
  await player.notify(
    "finished",
    Date.now(),
    () => prefs,
    () => false,
  );
  assert.equal(played, true);
});
test("逐类渠道优先于旧总开关，只弹和关闭不播，单响无需开启系统横幅", async () => {
  const { prefs, signal, played, player } = setup();
  prefs.notify.sound = false;
  prefs.notify.modes = { finished: "show", waiting: "sound", failed: "both" };
  await player.warm(prefs);
  await signal("finished");
  await signal("waiting");
  await signal("failed");
  assert.deepEqual(played, [65, 65]);
  prefs.notify.sound = true;
  prefs.notify.modes.waiting = "off";
  assert.equal(allowed(prefs, "waiting", false), false);
  assert.equal(allowed(prefs, "finished", false), false);
});
