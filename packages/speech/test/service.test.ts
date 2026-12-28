import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { supported } from "../src/index.ts";
import { modelStore } from "../src/model.ts";
import { service } from "../src/service.ts";
import { vocabulary } from "../src/words.ts";

async function setup(t: TestContext, enabled = true) {
  const dataDir = await mkdtemp(join(tmpdir(), "口述 中文-"));
  const worker = join(dataDir, "小 程序.mjs");
  await writeFile(
    worker,
    `
    let mode, seq;
    process.on("message",m=>{
      if(m.type==="start"){ mode=m.words[0];seq=0;process.send(String(process.pid));return }
      if(mode==="exit")process.exit(2);
      if(mode==="wait")return;
      if(mode==="bad")return process.send({bad:true});
      process.send(m.type==="finish"?String(process.pid):String(++seq));
    });
  `,
  );
  const asset = {
    name: "fixture",
    bytes: 1,
    sha256: createHash("sha256").update("x").digest("hex"),
    sources: [{ provider: "huggingface" as const, url: "https://huggingface.co/model" }],
  };
  await writeFile(join(dataDir, asset.name), "x");
  const instance = service(
    {
      worker,
      dataDir,
      executable: process.execPath,
      timeoutMs: 1500,
      idleMs: 150,
      dropFillers: () => true,
    },
    enabled,
    (dir, emit) => modelStore(dir, emit, [asset]),
  );
  t.after(async () => {
    await instance.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const events: string[] = [];
  instance.subscribe((e) => {
    if (e.type === "partial") events.push(e.text);
  });
  return { instance, h: instance.handlers, dataDir, events };
}
const session = { sessionId: "first" };
const start = { ...session, language: "zh", words: [] } as const;
const packet = { ...session, seq: 0, pcm: "AAAAAA==" };
test("各平台覆盖与不支持状态", async (t) => {
  for (const system of ["darwin", "win32"])
    for (const arch of ["x64", "arm64"]) assert.ok(supported(system, arch));
  assert.ok(!supported("win32", "ia32"));
  const { h } = await setup(t, false);
  assert.equal((await h.status({})).state, "unsupported");
  await assert.rejects(h.download({}), /unsupported/);
  await assert.rejects(h.start({ ...start, words: [] }), /unsupported/);
});
test("互斥，校验序号和 PCM 长度，排队保序，复用后空闲退出，没有录音文件", async (t) => {
  const { h, events, dataDir } = await setup(t);
  const input = { ...start, words: [] };
  const starting = h.start(input);
  await assert.rejects(h.start(input), /speech_busy/);
  await assert.rejects(h.removeModel({}), /speech_busy/);
  await starting;
  await assert.rejects(h.push({ ...packet, seq: 1 }), /invalid_audio/);
  for (const n of [0, 1, 32002])
    await assert.rejects(
      h.push({ ...packet, pcm: Buffer.alloc(n).toString("base64") }),
      /invalid_audio/,
    );
  await h.cancel({ sessionId: "other" });
  const [, , result] = await Promise.all([
    h.push(packet),
    h.push({ ...packet, seq: 1 }),
    h.finish(session),
  ]);
  assert.deepEqual(events, ["1", "2"]);
  await h.start(input);
  const { text } = await h.finish(session);
  assert.equal(text, result.text);
  await wait(350);
  assert.throws(() => process.kill(Number(text), 0), { code: "ESRCH" });
  assert.deepEqual((await readdir(dataDir)).sort(), ["fixture", "小 程序.mjs"]);
  await h.removeModel({});
  await assert.rejects(h.start(input), /model_missing/);
});
test("识别崩溃、回包异常、超时和主动停止均可立刻重试", async (t) => {
  const { h, instance } = await setup(t);
  for (const mode of ["exit", "bad", "wait"]) {
    await h.start({ ...start, words: [mode] });
    await assert.rejects(h.push(packet), mode === "wait" ? /speech_timeout/ : /speech_failed/);
  }
  await h.start({ ...start, words: ["wait"] });
  const pending = assert.rejects(h.push(packet), /cancelled/);
  const cancelled = h.cancel(session);
  await h.start({ ...start, words: [] });
  await Promise.all([pending, cancelled]);
  await h.push(packet);
  await instance.close();
  await assert.rejects(h.push(packet), /inactive/);
});
test("常用词只纠正明确的同音字和英文拼法，不误改短词、多音字、歧义和口头指代", () => {
  const tidy = vocabulary(["张晓明", "OliverCode", "银行长", "李明"], true);
  assert.equal(tidy("嗯，找张小明，呃，打开 oliver code。"), "找张晓明，打开 OliverCode。");
  assert.equal(tidy("嗯。那个就是嗯哼，李鸣和银行张。"), "嗯。那个就是嗯哼，李鸣和银行张。");
  assert.equal(tidy("张小名"), "张小名");
  assert.equal(vocabulary(["张晓明", "张晓鸣"], true)("张小明"), "张小明");
  assert.equal(vocabulary([], false)("嗯，呃，好的"), "嗯，呃，好的");
});

test("预加载后能手动释放，空闲自动释放也通知设置页，主进程私有调用不在工作进程里执行", async (t) => {
  const { instance, h } = await setup(t);
  const changes: boolean[] = [];
  instance.subscribe((event) => {
    if (event.type === "model" && event.model.loaded !== undefined)
      changes.push(event.model.loaded);
  });
  await h.preload({});
  assert.ok((await h.status({})).loaded);
  await h.unload({});
  assert.equal((await h.status({})).loaded, false);
  await h.preload({});
  await wait(350);
  assert.deepEqual(changes, [true, false, true, false]);
  await assert.rejects(h.keyStatus({ provider: "openai" }), { code: "access_denied" });
  await assert.rejects(h.recordings({}), { code: "access_denied" });
});
