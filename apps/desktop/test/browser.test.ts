import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BrowserDisplay } from "@olivercode/contracts";
import { clipLimit, clips } from "../src/browser/clips.ts";
import { geometry } from "../src/browser/display.ts";
import { authentication, bookmark } from "../src/browser/history.ts";

test("恢复保留本机开发路径，丢弃外站登录路由、查询、片段和含查询值的标题", () => {
  const record = { taskId: "t", url: "http://localhost/shop?q=内容#fragment", title: "查看内容" };
  assert.deepEqual(bookmark(record), { taskId: "t", url: "http://localhost/shop", title: "" });
  for (const path of ["/login", "/oauth/authorize", "/checkout", "/view?token=test"]) {
    const url = new URL(path, record.url).href;
    assert.ok(authentication(url));
    assert.equal(bookmark({ ...record, url })?.url, new URL(url).origin + new URL(url).pathname);
    assert.equal(
      bookmark({ ...record, url: new URL(path, "https://example.invalid").href }),
      undefined,
    );
  }
});
test("可用区域决定视口物理边界，旋转不超出窄屏", () => {
  const rect = { x: 30, y: 100, width: 370, height: 550 };
  for (const zoom of [1, 1.25, 1.5])
    for (const [width, height] of [
      [768, 1024],
      [1024, 768],
    ] as const) {
      const g = geometry(rect, BrowserDisplay.parse({ zoom, width, height, size: "tablet" }));
      assert.ok(g.bounds.width <= rect.width && g.bounds.height <= rect.height);
      assert.equal(g.viewSize.width, Math.round(width / zoom));
      assert.ok(Math.abs(g.viewSize.height * g.scale - g.bounds.height) < 2);
    }
});
test("录屏仅一个写入者，绑定页面、分块限额、回放后才能认领", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-video-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const video = clips(root);
  const ticket = { previewId: "page", ...(await video.start("page")) };
  await assert.rejects(video.start("other"), /busy/);
  const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString("base64");
  await assert.rejects(video.write({ ...ticket, previewId: "other" }, header), /expired/);
  await assert.rejects(video.write(ticket, "YWJj"), /invalid_file/);
  await video.write(ticket, header);
  await assert.rejects(video.finish(ticket, true), /access_denied/);
  const chunk = Buffer.alloc(1024 * 1024).toString("base64");
  for (let i = 0; i < clipLimit / 1024 / 1024 - 1; i++) await video.write(ticket, chunk);
  await assert.rejects(video.write(ticket, chunk), /too_large/);
  await video.finish(ticket, false);
  const small = { previewId: "page", ...(await video.start("page")) };
  await video.write(small, header);
  assert.equal((await video.review(small)).data, header);
  await assert.rejects(video.write(small, header), /expired/);
  const { path } = await video.finish(small, true);
  assert.ok(path);
  assert.equal(await readFile(path, "base64"), header);
  await assert.rejects(video.finish(small, true), /expired/);
});

import { Control, testSite } from "../src/browser/control.ts";
import { WebCall, webClient } from "../src/browser/transport.ts";

test("操作锁绑定任务和轮次，接手时丢弃在途结果，交回须重新授权", async () => {
  const task = { taskId: "a", turnId: "one" };
  const grant = {
    ...task,
    previewId: "one",
    origin: "http://localhost",
    pixels: false,
    record: false,
  };
  const request = { ...task, operation: { action: "status" as const } };
  const c = new Control();
  const signal = new AbortController().signal;
  const call = (patch = {}) =>
    c.run({ ...request, ...patch }, signal, async () => ({ untrusted: "page" }));
  await assert.rejects(call());
  c.start(grant);
  await assert.rejects(call({ turnId: "two" }));
  await assert.rejects(call({ taskId: "b" }));
  const pending = call();
  assert.equal(c.stop(), true);
  assert.throws(() => c.start(grant));
  await assert.rejects(pending);
  await assert.rejects(call());
  c.start({ ...grant });
  assert.deepEqual(await call(), { untrusted: "page" });
  c.stop();
  assert.equal(testSite("file:///tmp"), undefined);
  assert.equal(testSite("http://localhost/login?q=a"), "http://localhost");
  assert.equal(testSite("https://outside.invalid/"), "https://outside.invalid");
  assert.equal(testSite("http://127.0.0.1:8020/shop"), "http://127.0.0.1:8020");
});
test("转接中断只撤销对应轮次，迟到的主进程消息不复活调用", async () => {
  const messages: unknown[] = [];
  const controller = new AbortController();
  const rpc = webClient((m) => messages.push(m), new AbortController().signal);
  const scope = { taskId: "a", turnId: "b" };
  const pending = rpc.bridge.call({ ...scope, operation: { action: "shot" } }, controller.signal);
  controller.abort();
  await assert.rejects(pending);
  rpc.receive({
    type: "webResult",
    id: (messages[0] as { id: string }).id,
    reply: { untrusted: "late" },
  });
  assert.deepEqual(messages[1], { type: "webStop", ...scope });
});

import { consent } from "../src/browser/consent.ts";
import { appendLog, portion } from "../src/browser/control.ts";

test("新站点、任务期限、这一次、拒绝、操作同意和超时互相隔离", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const consented = consent(() => {}),
    scope = { taskId: "a", turnId: "t" };
  const site = "http://127.0.0.1:3000",
    other = "http://127.0.0.1:3001";
  const permit = (decision: "task" | "deny" | "once") => {
    const prompt = consented.pending("a");
    assert.ok(prompt);
    assert.throws(() => consented.answer({ ...prompt, turnId: "s", decision }));
    consented.answer({ ...prompt, decision });
  };
  await assert.rejects(consented.site("off", scope, site));
  await consented.site("local", scope, site);
  let job = consented.site("ask", scope, site);
  permit("once");
  await job;
  job = consented.site("ask", scope, site);
  permit("task");
  await job;
  await consented.site("ask", scope, site);
  job = consented.site("ask", scope, other);
  permit("deny");
  await assert.rejects(job);
  job = consented.effect(scope, site, "发送", ["标题 · 示例"]);
  assert.throws(() => permit("task"));
  permit("once");
  await job;
  job = consented.effect(scope, site, "发送", []);
  consented.cancel(scope);
  await assert.rejects(job);
  consented.clear("a");
  job = consented.site("ask", scope, site);
  t.mock.timers.tick(600_001);
  await assert.rejects(job, /timeout/);
  assert.equal(consented.pending("a"), undefined);
});
test("20 KB 分页能按 next 取余项，最近 50 条诊断有上限且去查询", () => {
  const items = Array.from({ length: 120 }, (_, i) => ({ i, text: "字".repeat(85) }));
  const first = portion(items);
  assert.ok(
    Buffer.byteLength(first.untrusted) > 18000 && Buffer.byteLength(first.untrusted) < 20000,
  );
  const { next } = JSON.parse(first.untrusted);
  assert.equal(JSON.parse(portion(items, next).untrusted).items[0].i, next);
  const entries: string[] = [];
  for (let i = 0; i < 60; i++)
    appendLog(entries, `${i} http://localhost/path?secret=abc#abc ${"x".repeat(512)}`);
  assert.equal(entries.length, 50);
  assert.ok(entries[0]?.startsWith("10 "));
  assert.ok(entries.every((m) => m.length <= 320 && !m.includes("abc")));
  const common = [
    "Uncaught SyntaxError: Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON",
    "Request failed with status code 500",
  ];
  const seen: string[] = [];
  for (const line of common) appendLog(seen, line);
  assert.deepEqual(seen, common);
  appendLog(seen, `bad key ghp_${"a".repeat(36)}`);
  assert.doesNotMatch(seen[2] ?? "", /ghp_/);
});

import { AppSettings, effectiveSettings } from "@olivercode/contracts";

test("网站访问默认先问，兼容旧开关，按任务、项目、本机继承", () => {
  assert.equal(AppSettings.parse({}).browserAccess, "ask");
  assert.equal(AppSettings.parse({ browserAccess: false }).browserAccess, "off");
  assert.equal(AppSettings.parse({ browserAccess: true }).browserAccess, "ask");
  const settings = AppSettings.parse({
    projectSettings: { "/app": { browserAccess: "local" } },
    taskSettings: { job: { projectDir: "/app", browserAccess: "off" } },
  });
  assert.equal(effectiveSettings(settings, "/app", "job").browserAccess, "off");
  assert.equal(effectiveSettings(settings, "/app", "other").browserAccess, "local");
  assert.equal(effectiveSettings(settings, "/other", "job").browserAccess, "ask");
});
test("同一轮操作超过两分钟仍有效，停止后不接受旧结果", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const c = new Control(),
    scope = { taskId: "a", turnId: "one" };
  c.start({ ...scope, previewId: "p", origin: "http://localhost", pixels: true, record: false });
  t.mock.timers.tick(360000);
  const run = () =>
    c.run(
      { ...scope, operation: { action: "status" } },
      new AbortController().signal,
      async () => ({ untrusted: "ok" }),
    );
  assert.equal((await run()).untrusted, "ok");
  c.stop();
  await assert.rejects(run());
});

import { createContext, runInContext } from "node:vm";
import { isolatedRead } from "../src/browser/inspect.ts";

test("录屏按键在事件目标处过滤密码框、输入文字与合成事件，停止后清空", async () => {
  class Field {
    localName = "input";
    password = false;
    matches(selector: string) {
      return this.password && selector.includes('input[type="password"]');
    }
  }
  const target = new Field();
  let keydown: (event: object) => void = () => assert.fail("没有监听按键");
  const context = createContext({
    HTMLElement: Field,
    innerWidth: 500,
    innerHeight: 300,
    scrollX: 0,
    scrollY: 0,
    document: {
      querySelectorAll: () => [],
      addEventListener: (name: string, handler: typeof keydown) => {
        if (name === "keydown") keydown = handler;
      },
    },
  });
  const wc = {
    executeJavaScriptInIsolatedWorld: async (_: number, [script]: [{ code: string }]) =>
      runInContext(script.code, context),
  } as unknown as Parameters<typeof isolatedRead>[0];
  const press = (key: string, options: object = {}) =>
    keydown({ isTrusted: true, key, composedPath: () => [target], ...options });
  const hint = async () => ((await isolatedRead(wc, { kind: "guard" })) as { key?: string }).key;
  await isolatedRead(wc, { kind: "watch" });
  press("Tab");
  assert.equal(await hint(), undefined);
  await isolatedRead(wc, { kind: "keys", enabled: true });
  press("v", { ctrlKey: true });
  assert.equal(await hint(), "Ctrl + V");
  press("a");
  press("Enter", { isTrusted: false });
  assert.equal(await hint(), undefined);
  target.password = true;
  press("v", { metaKey: true });
  target.password = false;
  assert.equal(await hint(), undefined);
  press("Enter");
  assert.equal(await hint(), "Enter");
  press("Tab");
  await isolatedRead(wc, { kind: "keys", enabled: false });
  assert.equal(await hint(), undefined);
});

test("手机调用走专用转接，信号取消只撤销对应任务，过期结果不能复活", async () => {
  const messages: unknown[] = [];
  const cancel = new AbortController();
  const rpc = webClient((m) => messages.push(m), new AbortController().signal);
  const scope = { taskId: "phone-task", turnId: "step" };
  const request = {
    ...scope,
    device: { name: "device_open", args: { deviceId: "avd:Pixel" } },
  } as const;
  const pending = rpc.bridge.device(request, cancel.signal);
  const first = WebCall.parse(messages[0]);
  assert.deepEqual(first.request, request);
  cancel.abort();
  await assert.rejects(pending, /access_denied/);
  assert.deepEqual(messages[1], { type: "webStop", ...scope });
  const second = rpc.bridge.device(request, new AbortController().signal);
  rpc.receive({ type: "webResult", id: first.id, reply: { untrusted: "late" } });
  rpc.receive({
    type: "webResult",
    id: WebCall.parse(messages[2]).id,
    reply: { untrusted: "fresh" },
  });
  assert.deepEqual(await second, { untrusted: "fresh" });
});
