import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { type TestContext, test } from "node:test";
import { AppSettings, TextApi, type TextProtocol, textAgentId } from "@olivercode/contracts";
import { fixture } from "../../engine/test/fixture.ts";
import { createText, type TextStore } from "../src/index.ts";
import { normalize } from "../src/network.ts";

async function local(t: TestContext) {
  const calls: { url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    calls.push({ url: req.url, headers: req.headers, body });
    if (req.url?.startsWith("/redirect")) {
      res.writeHead(307, { location: "/private" });
      res.end();
    } else if (req.url?.startsWith("/busy")) {
      res.writeHead(429);
      res.end("test-credential");
    } else if (req.url?.startsWith("/slow")) {
      // Cancelled by the caller.
    } else if (req.url?.endsWith("/models")) {
      res.end(
        JSON.stringify({ data: [{ id: "fast" }, { id: "fast" }, { id: "test-credential" }] }),
      );
    } else if (req.url?.endsWith("/messages")) {
      res.end(
        JSON.stringify({
          content: [{ type: "text", text: "整理标题" }],
          usage: { input_tokens: 20, output_tokens: 5 },
        }),
      );
    } else {
      res.end(
        JSON.stringify({
          choices: [
            { message: { content: body.includes("echo") ? "test-credential" : "整理标题" } },
          ],
          usage: { total_tokens: 25, cost: 0.02 },
        }),
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  const base = `http://127.0.0.1:${bound.port}`;
  const values = new Map<string, string>();
  let stored: ReturnType<typeof TextStore.parse> = [];
  let fail = false;
  function make(storage: "memory" | "encrypted" = "encrypted") {
    const service = createText({
      initial: structuredClone(stored),
      async save(next) {
        if (fail) throw Error();
        stored = next;
      },
      async vault(input) {
        if (input.action === "put") values.set(input.name, input.value);
        if (input.action === "delete") values.delete(input.name);
        return { storage, value: input.action === "get" ? values.get(input.name) : undefined };
      },
    });
    t.after(() => service.close());
    return service;
  }
  const config = (protocol: TextProtocol = "compatible", prefix = "/v1") => ({
    protocol,
    address: base + prefix,
    enabled: true,
    key: "test-credential",
    name: "写作",
    modelId: "fast",
  });
  return {
    calls,
    base,
    config,
    make,
    values,
    stored: () => stored,
    fail: () => {
      fail = true;
    },
  };
}
function pick(row: { serviceId: string; modelId: string }) {
  return { mode: "service" as const, serviceId: row.serviceId, modelId: row.modelId };
}
function identity(row: { serviceId: string; revision: string }) {
  return { serviceId: row.serviceId, revision: row.revision };
}
test("四种协议只访问本机假接口，凭据不进列表、模型、事件或存档，支持删除", async (t) => {
  const { calls, make, config, stored, values } = await local(t);
  const service = make();
  const events: unknown[] = [];
  service.subscribe((e) => events.push(e));
  for (const protocol of ["openai", "claude", "openrouter", "compatible"] as const) {
    const options = config(protocol);
    const result = await service.handlers.save(options);
    const previous = identity(result);
    assert.equal(result.storage, "encrypted");
    assert.deepEqual(
      await service.handlers.models({ protocol, address: options.address, previous }),
      ["fast"],
    );
    assert.equal(
      JSON.stringify([stored(), result, await service.handlers.list({}), events]).includes(
        options.key,
      ),
      false,
    );
    const reply = await service.generate(
      pick(result),
      "你好",
      new AbortController().signal,
      () => true,
    );
    assert.equal(reply?.text, "整理标题");
    assert.equal(reply?.tokens, 25);
    assert.equal(reply?.costUsd, protocol === "openrouter" ? 0.02 : undefined);
    const call = calls.at(-1);
    assert.equal(call?.url, protocol === "claude" ? "/v1/messages" : "/v1/chat/completions");
    assert.equal(
      call?.headers[protocol === "claude" ? "x-api-key" : "authorization"],
      protocol === "claude" ? options.key : `Bearer ${options.key}`,
    );
    assert.equal(call?.body.includes(options.key), false);
    assert.equal(call?.body.includes("tools"), false);
    await service.handlers.remove(previous);
    assert.equal(values.size, 0);
  }
  assert.equal(calls.length, 8);
  assert.equal(events.length, 8);
});
test("停用、错误凭据、过期修改、地址替换和保存失败不泄露旧密钥", async (t) => {
  const { make, config, base, calls, stored, fail, values } = await local(t);
  const service = make();
  const api = service.handlers;
  const row = await api.save({ ...config(), enabled: false });
  const previous = identity(row);
  await assert.rejects(
    service.generate(pick(row), "资料", new AbortController().signal, () => true),
    { code: "text_disabled" },
  );
  await assert.rejects(api.models({ protocol: "compatible", address: base, previous }), {
    code: "text_address_changed",
  });
  for (const address of [
    "http://example.invalid",
    "http://10.example.invalid",
    "http://172.32.0.1:11434/v1",
    "https://x:y@example.invalid",
    "https://example.invalid/a?key=a",
    "https://example.invalid/%xx",
  ])
    await assert.rejects(api.save({ ...config(), address }), { code: "text_address" });
  for (const host of ["192.168.1.20:11434", "10.0.0.8", "172.16.3.4", "studio.local"])
    assert.equal(normalize(`http://${host}/v1/`), `http://${host}/v1`);
  const next = await api.save({ ...config(), previous, key: undefined });
  await assert.rejects(api.remove(previous), { code: "text_changed" });
  const entry = stored()[0];
  assert.ok(entry);
  entry.address = base;
  await assert.rejects(
    make().generate(pick(next), "a", new AbortController().signal, () => true),
    { code: "text_storage" },
  );
  fail();
  await assert.rejects(api.save({ ...config(), previous: identity(next), key: "new-credential" }), {
    code: "text_storage",
  });
  assert.equal(values.size, 1);
  assert.equal(calls.length, 0);
});
test("内存凭据重启后要重填，本机程序可不填。拒绝跳转、回显和超时也不重试", async (t) => {
  const { make, config, calls } = await local(t);
  const service = make("memory");
  await service.handlers.save(config());
  const after = await make().handlers.list({});
  assert.equal(after[0]?.storage, "missing");
  const row = await service.handlers.save({ ...config(), key: undefined });
  await service.generate(pick(row), "a", new AbortController().signal, () => true);
  assert.equal(calls[0]?.headers.authorization, undefined);
  for (const [path, prompt, code] of [
    ["/redirect", "资料", "text_network"],
    ["/v1", "echo", "text_response"],
    ["/slow", "资料", "text_timeout"],
  ] as const) {
    const item = await service.handlers.save(config("openai", path));
    await assert.rejects(
      service.generate(pick(item), prompt, AbortSignal.timeout(500), () => true),
      { code },
    );
  }
  assert.equal(calls.length, 4);
});
test("真实引擎按项目取标题规则，限次与重新请求去重，项目禁用和敏感文件不发送", async (t) => {
  const { make, config, calls } = await local(t);
  const text = make();
  const row = await text.handlers.save(config());
  const service = pick(row);
  let settings = AppSettings.parse({
    textModels: { title: service, commit: service },
    textLimits: { title: 2 },
  });
  const f = await fixture(t, { turns: [] }, 3, undefined, {
    appSettings: () => settings,
    textGenerator: text.generate,
    textModels: settings.textModels,
    textLimits: settings.textLimits,
  });
  const projectDir = f.projectDir;
  settings = AppSettings.parse({
    ...settings,
    titleInstructions: { global: "用中文", projects: { [projectDir]: "先写模块" } },
  });
  const input = {
    type: "generate_text",
    requestId: "first",
    purpose: "title",
    projectDir,
    input: "优化登录按钮",
  } as const;
  const [a, b] = await Promise.all([f.send(input), f.send(input)]);
  assert.deepEqual(a, b);
  assert.ok(a.type === "generate_text" && a.source === "model");
  assert.ok(calls[0]);
  assert.ok(calls[0].body.includes("先写模块"));
  assert.equal(JSON.parse(calls[0].body).max_tokens, 1024);
  assert.ok(!calls[0]?.body.includes(projectDir));
  await f.send({ ...input, requestId: "second", projectDir: undefined });
  assert.ok(calls[1]?.body.includes("用中文"));
  const full = await f.send({ ...input, requestId: "third" });
  assert.ok(full.type === "generate_text" && full.reason === "text_limit");
  await f.send({ ...input, requestId: "fourth", purpose: "commit", paths: ["dev/.env.local"] });
  settings.projectAllowedAgents = { [projectDir]: [] };
  const blocked = await f.send({ ...input, requestId: "fifth", purpose: "commit" });
  assert.ok(blocked.type === "generate_text" && blocked.reason === "text_project");
  const usage = await f.send({ type: "usage", from: 0, to: Date.now() + 1, bucket: "day" });
  assert.ok(usage.type === "usage");
  assert.equal(usage.smallJobs?.[0]?.calls, 2);
  assert.equal(usage.smallJobs?.[0]?.totalTokens, 50);
  assert.equal(usage.smallJobs?.[0]?.agentId, textAgentId(row.serviceId));
  await f.reopen();
  await f.send({ ...input, requestId: "second", projectDir: undefined });
  assert.equal(calls.length, 2);
});
test("服务限流时保留口述原稿，不自动切换或重试", async (t) => {
  const { make, config, calls } = await local(t);
  const text = make();
  const row = await text.handlers.save(config("openai", "/busy"));
  const f = await fixture(t, { turns: [] }, 3, undefined, {
    textGenerator: text.generate,
    textModels: { speech: pick(row) },
  });
  const input = {
    type: "generate_text",
    requestId: "one",
    purpose: "speech",
    input: "还没整理",
  } as const;
  const a = await f.send(input);
  assert.ok(
    a.type === "generate_text" &&
      a.text === input.input &&
      a.source === "local" &&
      a.reason === "text_quota",
  );
  await f.send(input);
  assert.equal(calls.length, 1);
  assert.equal(TextApi.methods.save.input.safeParse({ ...config(), extra: true }).success, false);
});
