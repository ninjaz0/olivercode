import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SpeechModel } from "@olivercode/contracts";
import { files, modelInfo, modelStore } from "../src/model.ts";

const bytes = Buffer.from("ten bytes!");
const asset = {
  name: "model",
  url: "https://huggingface.co/test",
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "模型 目录-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let done = Promise.withResolvers<SpeechModel>();
  const history: SpeechModel[] = [];
  const writing = Promise.withResolvers<void>();
  const store = modelStore(
    dir,
    (model) => {
      history.push(model);
      if (model.state === "downloading" && model.received) writing.resolve();
      if (model.state !== "downloading") done.resolve(model);
    },
    [asset],
  );
  function download() {
    done = Promise.withResolvers<SpeechModel>();
    store.download();
    assert.ok(store.busy());
    return done.promise;
  }
  return {
    writing,
    dir,
    store,
    history,
    download,
    path: join(dir, "model"),
    part: join(dir, "model.part"),
  };
}

test("固定版本和来源，只有三份原始文件，下载前列出作者和协议", () => {
  assert.equal(modelInfo.bytes, 240800667);
  assert.match(modelInfo.license.name, /FunASR 1.1/);
  assert.match(modelInfo.converter, /csukuangfj/);
  assert.equal(files.length, 3);
  for (const file of files) {
    assert.match(
      file.url,
      /^https:\/\/(huggingface\.co|raw\.githubusercontent\.com)\/.+\/[\da-f]{40}\//,
    );
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert.match(file.name, /^[a-z0-9]+(?:\.[a-z0-9]+)*$/);
  }
});

test("续传必须匹配完整区间，校验失败不能启用，同名损坏文件可以修复", async (t) => {
  const { store, download, path, part, history } = await setup(t);
  await writeFile(part, bytes.subarray(0, 4));
  const headers = { "content-range": "bytes 4-9/10" };
  let response = new Response(bytes.subarray(4), {
    status: 206,
    headers: { "content-range": "bytes 0-5/10" },
  });
  const seen: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("Range"));
    return response;
  });
  assert.equal((await store.status()).received, 4);
  assert.equal((await download()).error, "damaged");
  assert.deepEqual(await readFile(part), bytes.subarray(0, 4));
  response = new Response("broken", { status: 206, headers });
  assert.equal((await download()).state, "broken");
  await assert.rejects(readFile(part), { code: "ENOENT" });
  await writeFile(part, bytes.subarray(0, 4));
  response = new Response(bytes.subarray(4), { status: 206, headers });
  assert.equal((await download()).state, "ready");
  assert.deepEqual(await readFile(path), bytes);
  assert.ok(history.some((x) => x.state === "downloading" && x.received === 10));
  await writeFile(path, Buffer.alloc(10));
  assert.equal((await store.status()).state, "broken");
  response = new Response(bytes);
  assert.equal((await download()).state, "ready");
  assert.deepEqual(seen, ["bytes=4-", "bytes=4-", "bytes=4-", null]);
  await store.remove();
  assert.equal((await store.status()).state, "missing");
});

test("下载取消保留半份，重启后服务器忽略 Range 时从头写，不拼错内容", async (t) => {
  const { writing, store, download, path, part } = await setup(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    if (++calls === 1)
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0, 3));
            init.signal?.addEventListener("abort", () => controller.error(new Error()));
          },
        }),
      );
    return new Response(bytes);
  });
  const stopped = download();
  store.download();
  await writing.promise;
  await store.cancel();
  assert.equal((await stopped).error, undefined);
  assert.equal(calls, 1);
  assert.deepEqual(await readFile(part), bytes.subarray(0, 3));
  assert.equal((await download()).state, "ready");
  assert.deepEqual(await readFile(path), bytes);
});

test("拒绝不受信任的重定向、错误长度、超长和不足的数据", async (t) => {
  const { download, path, store } = await setup(t);
  let response = Response.redirect("https://example.invalid/test");
  const requests: URL[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    requests.push(url);
    return response;
  });
  assert.equal((await download()).error, "failed");
  assert.equal(requests.length, 1);
  for (response of [
    new Response(bytes, { headers: { "content-length": "20" } }),
    new Response("too many bytes"),
  ])
    assert.equal((await download()).error, "damaged");
  response = new Response("cut");
  assert.equal((await download()).error, "offline");
  assert.equal((await store.status()).received, 3);
  await assert.rejects(readFile(path), { code: "ENOENT" });
});

test("不沿目录链接或多重硬链接写文件，删除只限清单里的名字", async (t) => {
  const { dir, part, download, store } = await setup(t);
  const other = join(dir, "keep.txt");
  await writeFile(other, "keep");
  await link(other, part);
  assert.equal((await download()).error, "damaged");
  await store.remove();
  assert.deepEqual(await readdir(dir), ["keep.txt"]);
  const shortcut = join(dir, "shortcut");
  await symlink(dir, shortcut, "junction");
  const redirected = modelStore(shortcut, () => {}, [asset]);
  assert.equal((await redirected.status()).state, "broken");
  await assert.rejects(redirected.remove(), /damaged/);
  assert.equal(await readFile(other, "utf8"), "keep");
});
