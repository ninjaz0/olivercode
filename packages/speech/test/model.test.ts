import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SpeechModel } from "@olivercode/contracts";
import { files, modelInfo, modelStore, prepareVad, silero } from "../src/model.ts";

const bytes = Buffer.from("ten bytes!");
const asset = {
  name: "model",
  sources: [{ provider: "huggingface" as const, url: "https://huggingface.co/test" }],
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
async function setup(t: TestContext, mirrors = false) {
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
    [
      mirrors
        ? {
            ...asset,
            sources: [
              { provider: "modelscope", url: "https://modelscope.cn/test" },
              ...asset.sources,
            ],
          }
        : asset,
    ],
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

test("固定版本和来源，只需下载两份原始文件，下载前列出作者和协议", () => {
  assert.equal(modelInfo.bytes, 239549735);
  assert.equal(silero.bytes, 1250932);
  assert.match(silero.url, /^https:\/\/raw\.githubusercontent\.com\/.+\/[\da-f]{40}\//);
  assert.match(modelInfo.license.name, /FunASR 1.1/);
  assert.match(modelInfo.converter, /csukuangfj/);
  assert.equal(files.length, 2);
  for (const file of files) {
    assert.deepEqual(
      file.sources.map((s) => s.provider),
      ["modelscope", "huggingface"],
    );
    for (const source of file.sources)
      assert.match(source.url, /^https:\/\/(modelscope\.cn|huggingface\.co)\/.+\/[\da-f]{40}\//);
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
  for (const target of [
    "https://example.invalid/test",
    "http://modelscope.cn/test",
    "https://modelscope.cn.example.invalid/test",
    "https://huggingface.co.example.invalid/test",
    "https://notmodelscope.cn/test",
    "https://nothf.co/test",
  ]) {
    requests.length = 0;
    response = Response.redirect(target);
    assert.equal((await download()).error, "failed");
    assert.equal(requests.length, 1);
  }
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

test("魔搭中断后从同一个字节续传，HF 成功后重启仍显示真实来源", async (t) => {
  const { download, history, path, dir } = await setup(t, true);
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    requests.push(url.hostname);
    if (url.hostname === "modelscope.cn")
      return Response.redirect("https://cdn-lfs-cn-1.modelscope.cn/data");
    if (url.hostname === "cdn-lfs-cn-1.modelscope.cn") return new Response(bytes.subarray(0, 4));
    assert.equal(new Headers(init.headers).get("Range"), "bytes=4-");
    return new Response(bytes.subarray(4), {
      status: 206,
      headers: { "content-range": "bytes 4-9/10" },
    });
  });
  assert.equal((await download()).provider, "huggingface");
  assert.deepEqual(requests, ["modelscope.cn", "cdn-lfs-cn-1.modelscope.cn", "huggingface.co"]);
  assert.ok(history.some((m) => m.provider === "modelscope"));
  assert.ok(history.some((m) => m.provider === "huggingface" && m.received === 4));
  assert.equal((await modelStore(dir, () => {}, [asset]).status()).provider, "huggingface");
  assert.deepEqual(await readFile(path), bytes);
});
test("魔搭的非 LFS 词表会随 200 返回局部区间，校验无误才接受", async (t) => {
  const { download, part, path, dir } = await setup(t, true);
  await writeFile(part, bytes.subarray(0, 3));
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(bytes.subarray(3), { headers: { "content-range": "bytes 3-9/10" } }),
  );
  assert.equal((await download()).provider, "modelscope");
  assert.equal((await modelStore(dir, () => {}, [asset]).status()).provider, "modelscope");
  assert.deepEqual(await readFile(path), bytes);
});
test("两边不能互跳 CDN，错误摘要不沿用，坏前缀会从最后一个来源重新取", async (t) => {
  const { download, store, path } = await setup(t, true);
  let mode = 0;
  const hosts: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    hosts.push(url.hostname);
    if (mode === 0)
      return Response.redirect(
        url.hostname === "modelscope.cn"
          ? "https://us.aws.cdn.hf.co/blob"
          : "https://cdn-lfs-cn-1.modelscope.cn/blob",
      );
    if (url.hostname === "modelscope.cn") return new Response(Buffer.alloc(mode === 1 ? 10 : 3));
    if (new Headers(init.headers).has("Range"))
      return new Response(bytes.subarray(3), {
        status: 206,
        headers: { "content-range": "bytes 3-9/10" },
      });
    return new Response(bytes);
  });
  assert.equal((await download()).error, "failed");
  assert.deepEqual(hosts, ["modelscope.cn", "huggingface.co"]);
  for (mode = 1; mode <= 2; mode++) {
    hosts.length = 0;
    assert.equal((await download()).state, "ready");
    assert.equal(hosts.length, mode === 1 ? 2 : 3);
    assert.deepEqual(await readFile(path), bytes);
    await store.remove();
  }
});
test("慢速来源切换时保留已收到的前缀", async (t) => {
  const { download } = await setup(t, true);
  let now = 100;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.hostname === "modelscope.cn")
      return new Response(
        new ReadableStream({
          pull(controller) {
            now += 16000;
            controller.enqueue(bytes.subarray(0, 2));
          },
        }),
      );
    assert.equal(new Headers(init.headers).get("Range"), "bytes=2-");
    return new Response(bytes.subarray(2), {
      status: 206,
      headers: { "content-range": "bytes 2-9/10" },
    });
  });
  assert.equal((await download()).provider, "huggingface");
});

test("本地和随包的人声检测文件都要校验，坏文件不能互相覆盖", async (t) => {
  const { dir, store } = await setup(t);
  const legacy = join(dir, silero.name),
    bundle = join(dir, "打包 文件");
  await writeFile(legacy, "old");
  await writeFile(bundle, Buffer.alloc(silero.bytes));
  await assert.rejects(prepareVad(dir, bundle, new AbortController().signal), /damaged/);
  assert.equal(await readFile(legacy, "utf8"), "old");
  await store.remove();
  assert.deepEqual(await readdir(dir), ["打包 文件"]);
});

test("磁盘不足时不会换源或写入数据", async (t) => {
  const { dir } = await setup(t);
  const done = Promise.withResolvers<SpeechModel>();
  const store = modelStore(
    dir,
    (m) => {
      if (m.state !== "downloading") done.resolve(m);
    },
    [
      {
        ...asset,
        bytes: Number.MAX_SAFE_INTEGER,
        sources: [{ provider: "modelscope", url: "https://modelscope.cn/test" }, ...asset.sources],
      },
    ],
  );
  const request = t.mock.method(globalThis, "fetch", async () => new Response(bytes));
  store.download();
  assert.equal((await done.promise).error, "no_space");
  assert.equal(request.mock.callCount(), 1);
  assert.equal((await readFile(join(dir, "model.part"))).length, 0);
});

test("本机复用按文件清单验证每个摘要后才启用，失败不留临时文件，不改动原目录", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "已有 模型"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const dest = join(source, "副本");
  const signal = new AbortController().signal;
  const model = modelStore(dest, () => {}, [asset, { ...asset, name: "tokens.txt" }]);
  await writeFile(join(source, "model"), bytes);
  await writeFile(join(source, "tokens.txt"), Buffer.alloc(bytes.length));
  await assert.rejects(model.reuse(source, signal));
  assert.deepEqual(await readdir(dest), []);
  await writeFile(join(source, "tokens.txt"), bytes);
  await model.reuse(source, signal);
  assert.equal((await model.status()).provider, "local");
  assert.equal((await model.status()).state, "ready");
  await model.remove();
  assert.deepEqual(await readFile(join(source, "tokens.txt")), bytes);
  assert.equal((await model.status()).state, "missing");
});

test("复用朗读模型支持上游文件名和应用内文件名，不把识别模型当成朗读模型", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "朗读 复用"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const reader = (folder: string) =>
    modelStore(
      join(root, folder),
      () => {},
      [{ ...asset, name: "melo-model.int8.onnx" }],
      undefined,
      "melo",
    );
  await writeFile(join(root, "model.int8.onnx"), bytes);
  await reader("甲").reuse(root, signal);
  await writeFile(join(root, "甲", "model.int8.onnx"), Buffer.alloc(bytes.length));
  const other = reader("乙");
  await other.reuse(join(root, "甲"), signal);
  assert.equal((await other.status()).state, "ready");
});
