import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { SpeechProvider, voiceProviders } from "@olivercode/contracts";
import { spokenAudio, wav } from "../src/audio.ts";
import { narrate, transcribe } from "../src/cloud.ts";

test("只发检测到的人声，静音不开口，首尾裁切不重复，WAV 长度与实际一致", () => {
  const pcm = Buffer.alloc(80000, 1);
  assert.equal(spokenAudio(pcm, [], false).length, 0);
  assert.equal(spokenAudio(pcm, [[1, 2]], false), pcm);
  const body = spokenAudio(
    pcm,
    [
      [0, 2000],
      [2500, 3000],
      [39000, 40000],
    ],
    true,
  );
  assert.equal(body.length, (3000 + 2048 + 1000 + 4096) * 2);
  const file = wav(body);
  assert.equal(file.readUInt32LE(24), 16000);
  assert.equal(file.readUInt32LE(40), body.length);
  assert.deepEqual(file.subarray(44), body);
  assert.throws(() => wav(Buffer.alloc(3)));
});

test("四家识别、翻译和朗读的实际 HTTP 报文只送到回环假服务，密钥、格式和路由相互隔离", async (t) => {
  const seen: { url: string; body: string; auth?: string | string[]; key?: string | string[] }[] =
    [];
  const urls: string[] = [];
  let redirect = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = req.url ?? "";
    seen.push({
      url,
      body: Buffer.concat(chunks).toString("utf8"),
      auth: req.headers.authorization,
      key: req.headers["xi-api-key"],
    });
    if (redirect) {
      res.writeHead(307, { location: "/unexpected" }).end();
      return;
    }
    if (url.includes("text-to-speech/") || url.endsWith("/speech") || url.endsWith("/tts")) {
      res.writeHead(200, { "content-type": "audio/mpeg" }).end("demo");
    } else
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ text: " 假服务 " }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const transport: typeof fetch = async (url, init) => {
    const target = new URL(String(url));
    urls.push(target.href);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    return fetch(`http://127.0.0.1:${address.port}${target.pathname}${target.search}`, init);
  };
  const pairs = {
    openai: [
      "https://api.openai.com/v1/audio/transcriptions",
      "https://api.openai.com/v1/audio/speech",
    ],
    xai: ["https://api.grok.com/v1/stt", "https://api.grok.com/v1/tts"],
    elevenlabs: [
      "https://api.elevenlabs.io/v1/speech-to-text",
      "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128",
    ],
    openrouter: [
      "https://openrouter.ai/api/v1/audio/transcriptions",
      "https://openrouter.ai/api/v1/audio/speech",
    ],
  };
  const key = "test-key-local-only",
    signal = new AbortController().signal;
  for (const provider of SpeechProvider.options) {
    const access = { provider, key, signal, transport };
    assert.equal(await transcribe(access, Buffer.alloc(640), "zh", false), "假服务");
    assert.equal(
      await narrate(access, "只读这句", "zh", "../../no"),
      Buffer.from("demo").toString("base64"),
    );
    assert.deepEqual(urls.slice(-2), pairs[provider]);
    for (const call of seen.slice(-2)) {
      assert.equal(call.auth, provider === "elevenlabs" ? undefined : `Bearer ${key}`);
      assert.equal(call.key, provider === "elevenlabs" ? key : undefined);
      assert.ok(!call.body.includes(key) && !call.body.includes("../"));
      if (provider === "openrouter")
        assert.deepEqual(JSON.parse(call.body).provider, {
          ...(call.url.endsWith("/speech")
            ? { options: { elevenlabs: { language_code: "zh" } } }
            : {}),
          only: ["elevenlabs"],
          allow_fallbacks: false,
        });
    }
    assert.ok(seen.at(-2)?.body.includes(voiceProviders[provider].recognition));
    // xAI ignores options that arrive after the audio.
    if (provider !== "openrouter")
      assert.ok(
        (seen.at(-2)?.body.indexOf('name="file"') ?? 0) >
          (seen.at(-2)?.body.lastIndexOf(provider === "xai" ? 'name="language"' : 'name="model') ??
            0),
      );
    assert.ok(seen.at(-2)?.body.includes(provider === "openrouter" ? "UklG" : "RIFF"));
    assert.ok(seen.at(-1)?.body.includes("只读这句"));
  }
  const access = { provider: "openai", key, signal, transport } as const;
  assert.equal(await transcribe(access, Buffer.alloc(640), "auto", true), "假服务");
  assert.equal(seen.at(-1)?.url, "/v1/audio/translations");
  assert.ok(seen.at(-1)?.body.includes("whisper-1"));
  redirect = true;
  await assert.rejects(narrate(access, "测试", "en", ""), { code: "voice_remote" });
  assert.equal(seen.length, 10);
  assert.equal(urls.length, 10);
});
test("服务错误、密钥回显、过量响应、取消只返回固定错误，不改用其他地址", async () => {
  const key = "secret-for-test";
  for (const [res, code] of [
    [Response.json({ text: key }), "voice_remote"],
    [new Response(key, { status: 401 }), "voice_key"],
    [new Response(key, { status: 429 }), "voice_quota"],
    [new Response(" ".repeat(600000)), "voice_remote"],
    [new Response("malformed"), "voice_remote"],
  ] as const) {
    let n = 0;
    await assert.rejects(
      transcribe(
        {
          provider: "xai",
          key,
          signal: AbortSignal.timeout(10000),
          transport: async () => {
            n++;
            return res;
          },
        },
        Buffer.alloc(10),
        "auto",
        false,
      ),
      { code, message: code },
    );
    assert.equal(n, 1);
  }
  await assert.rejects(
    narrate(
      { provider: "xai", key, signal: AbortSignal.abort(), transport: async () => assert.fail() },
      "demo",
      "zh",
      "",
    ),
    { code: "cancelled" },
  );
});
