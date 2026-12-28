import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AppSettings, SpeechApi } from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { wav } from "@olivercode/speech/audio";
import { recordings, speechKeys } from "../src/speechFiles.ts";
import { speechMain } from "../src/speechMain.ts";
import { parseCall } from "../src/wire.ts";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "语音 主进程 "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secrets = new Map<string, string>();
  const vault: Vault = async (request) => {
    if (request.action === "put") secrets.set(request.name, request.value);
    if (request.action === "delete") secrets.delete(request.name);
    return {
      storage: "encrypted",
      value: request.action === "get" ? secrets.get(request.name) : undefined,
    };
  };
  return { root, vault, secrets };
}
const secret = "fake-small-example";
test("密钥只进加密存储，无法加密时回滚，轮换和移除清理旧版本", async (t) => {
  const { root, vault, secrets } = await setup(t);
  const keys = speechKeys(root, vault);
  await keys.set("openai", secret);
  assert.equal(await keys.read("openai"), secret);
  assert.ok(!(await readFile(join(root, "speech-keys", "openai.json"), "utf8")).includes(secret));
  const temporary = speechKeys(root, async (request) => ({
    ...(await vault(request)),
    storage: "memory",
  }));
  await assert.rejects(temporary.set("openai", "test"), { code: "voice_encryption" });
  assert.equal(secrets.size, 1);
  assert.equal(await keys.read("openai"), secret);
  await keys.set("openai", "second");
  assert.deepEqual([...secrets.values()], ["second"]);
  await keys.set("openai");
  assert.equal(await keys.has("openai"), false);
  assert.equal(secrets.size, 0);
});
test("只有用户点过的本机录音能随草稿再次提交，篡改、任务删除、过期和关闭留存都立即失效", async (t) => {
  const { root } = await setup(t);
  let now = 100000000,
    days = 0;
  const store = recordings(
    root,
    () => days,
    () => now,
  );
  const audio = wav(Buffer.alloc(8000, 1));
  assert.equal(await store.put(audio), undefined);
  days = 1;
  const item = await store.put(audio);
  assert.ok(item);
  const path = join(root, "voice-recordings", `${item.clipId}.wav`);
  assert.throws(() => SpeechApi.methods.attach.input.parse({ clipId: item.clipId, path: "other" }));
  await assert.rejects(store.validate(path));
  const actual = await store.attach(item.clipId);
  await recordings(
    root,
    () => days,
    () => now,
  ).validate(actual);
  await store.bind([actual], "task");
  await store.prune("task");
  assert.deepEqual(await store.list(), []);
  await assert.rejects(readFile(path));
  const second = await store.put(audio);
  assert.ok(second);
  const changed = await store.attach(second.clipId);
  await writeFile(changed, Buffer.alloc(audio.length, 2));
  await assert.rejects(store.read(second.clipId));
  await assert.rejects(store.validate(changed));
  now += 86400001;
  await store.prune();
  await assert.rejects(readFile(changed));
  for (let i = 0; i < 21; i++) await store.put(audio);
  assert.equal((await store.list()).length, 20);
  days = 0;
  await store.prune();
  assert.deepEqual(await readdir(join(root, "voice-recordings")), ["clips.json"]);
});
test("默认只转交本机识别，不落盘，不把密钥送进工作进程，试录不留存，在线先同意再发且静音零请求", async (t) => {
  const { root, vault } = await setup(t);
  const prefs = AppSettings.parse({}).voice;
  let sensitive = "",
    requests = 0,
    consent = false,
    dialogs = 0,
    detected = false;
  const main = speechMain({
    root,
    vault,
    preferences: () => prefs,
    real: () => true,
    visible: () => true,
    grant: () => {},
    choose: async () => undefined,
    save: async () => null,
    confirm: async (title, body) => {
      assert.match(title, /OpenAI/);
      assert.match(body, /扣费/);
      dialogs++;
      return consent;
    },
    call: async (call) => {
      sensitive += JSON.stringify(call);
      return call.method === "finish"
        ? { text: "本机", regions: detected ? [[0, 1000]] : [] }
        : { ok: true };
    },
    transport: async (url, options) => {
      assert.equal(new Headers(options?.headers).get("Authorization"), `Bearer ${secret}`);
      requests++;
      return String(url).endsWith("/speech")
        ? new Response("demo", { headers: { "Content-Type": "audio/mp3" } })
        : Response.json({ text: "在线结果" });
    },
  });
  t.after(() => main.close());
  const send = (method: string, input: unknown) =>
    main.dispatch(parseCall({ service: "speech", method, input }));
  const id = { sessionId: "session" };
  const start = (trial = false) =>
    send("start", { ...id, language: "auto", words: [], trial, destination: prefs.destination });
  async function run(trial = false) {
    await start(trial);
    await send("push", { ...id, pcm: Buffer.alloc(2000, 1).toString("base64"), seq: 0 });
    return SpeechApi.methods.finish.output.parse(await send("finish", id));
  }
  assert.equal((await run()).text, "本机");
  assert.deepEqual(await readdir(root), []);
  prefs.keepAudio = 1;
  assert.ok(!(await run(true)).recording);
  const recording = (await run()).recording;
  assert.ok(recording);
  assert.deepEqual(await send("recordings", {}), [recording]);
  const key = { provider: "openai" };
  prefs.destination = "openai";
  await assert.rejects(start(), { code: "voice_consent" });
  await assert.rejects(send("prepareOnline", key), { code: "voice_key" });
  await send("setKey", { ...key, secret });
  assert.deepEqual(await send("keyStatus", key), { saved: true });
  await assert.rejects(send("prepareOnline", key), { code: "cancelled" });
  consent = true;
  await send("prepareOnline", key);
  assert.equal((await run(true)).text, "");
  assert.equal(requests, 0);
  detected = true;
  assert.equal((await run(true)).text, "在线结果");
  assert.equal(requests, 1);
  prefs.translate = true;
  await assert.rejects(start(), { code: "voice_consent" });
  prefs.narration = "openai";
  await send("synthesize", { ...id, source: "openai", text: "念这个", language: "zh", voice: "" });
  assert.equal(requests, 2);
  assert.equal(dialogs, 3);
  assert.ok(!sensitive.includes(secret) && !sensitive.includes("念这个"));
  main.reset();
  await assert.rejects(start(), { code: "voice_consent" });
});

test("页面退出时中断本机朗读，丢弃迟到的音频", async (t) => {
  const { root, vault } = await setup(t);
  const prefs = AppSettings.parse({}).voice;
  prefs.narration = "melo";
  const audio = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const calls: string[] = [];
  const api = speechMain({
    root,
    vault,
    preferences: () => prefs,
    real: () => true,
    visible: () => true,
    grant: () => {},
    choose: async () => undefined,
    save: async () => null,
    confirm: async () => false,
    call: async (call) => {
      calls.push(call.method);
      if (call.method === "synthesize") {
        started.resolve();
        return audio.promise;
      }
      return { ok: true };
    },
  });
  t.after(() => api.close());
  const waiting = api.dispatch(
    parseCall({
      service: "speech",
      method: "synthesize",
      input: { source: "melo", sessionId: "read", language: "zh", voice: "", text: "测试" },
    }),
  );
  await started.promise;
  api.reset();
  audio.resolve({ audio: "YQ==" });
  await assert.rejects(waiting, { code: "cancelled" });
  assert.deepEqual(calls, ["synthesize", "cancelSynthesis"]);
});
