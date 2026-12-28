import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BrowserWindow } from "electron";
import type { Rect } from "../src/window-state.ts";

// Exercise the same handlers and layout as the desktop without launching Chromium.
const hook = registerHooks({
  resolve(name, context, next) {
    if (name === "electron")
      return {
        shortCircuit: true,
        url:
          "data:text/javascript," +
          encodeURIComponent(`
      import {EventEmitter} from "node:events";
      export const protocol={},nativeImage={},dialog={},screen={},BrowserWindow=class {},Menu={};
      export const session={fromPartition:()=>Object.assign(new EventEmitter(),{
        async clearAuthCache(){},async clearCache(){},async clearData(){},async closeAllConnections(){},webRequest:{onBeforeRequest(fn){this.before=fn}}, setPermissionCheckHandler(){},setPermissionRequestHandler(fn){this.permission=fn},
        setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){},setSpellCheckerEnabled(){}
      })};
      export class WebContentsView{
        constructor(options){this.webContents.session=options.webPreferences.session;Object.defineProperty(this.webContents,"zoom",{get:()=>this.webContents.session.zoom})}
        setBounds(r){this.bounds=r}
        setVisible(v){this.visible=v}
        getVisible(){return this.visible}
        webContents=Object.assign(new EventEmitter(),{
          async executeJavaScriptInIsolatedWorld(_id,[script]){if(script.code.includes('"kind":"dirty"'))return !!this.dirty;return {width:100,height:100,boxes:[]}},
          isDevToolsOpened(){return !!this.tools},openDevTools(){this.tools=true},closeDevTools(){this.tools=false},
          setWindowOpenHandler(fn){this.open=fn},async loadURL(url){this.url=url},
          getURL(){return this.url},getTitle(){return ""},isLoading(){return false},
          navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
          isDestroyed(){return !!this.closed},close(){this.closed=true;this.emit("destroyed")},
          setZoomFactor(z){this.session.zoom=z},enableDeviceEmulation({scale}){this.emulatedZoom=scale},
          async capturePage(){return {isEmpty:()=>false,toPNG:()=>Buffer.from(this.url)}}
        })
      }
    `),
      };
    return next(name, context);
  },
});
const { createPreview } = await import("../src/preview.ts");
const { dialog } = await import("electron");
hook.deregister();

type View = {
  visible: boolean;
  bounds: Rect;
  webContents: EventEmitter & {
    zoom: number;
    closed: boolean;
    session: object;
    emulatedZoom: number;
  };
};
function setup() {
  const views = new Set<View>();
  const win = Object.assign(new EventEmitter(), {
    size: [1000, 600],
    getContentSize() {
      return this.size;
    },
    isDestroyed: () => false,
    contentView: {
      addChildView: (v: View) => views.add(v),
      removeChildView: (v: View) => views.delete(v),
    },
  });
  const errors: string[] = [];
  const host = createPreview(
    win as unknown as BrowserWindow,
    (s) => {
      if (s.error) errors.push(s.error);
    },
    () => {},
  );
  const api = host.handlers;
  const show = (previewId: string, x: number, visible = true, zoom = 1) =>
    api.previewBounds({ previewId, bounds: { x, y: 0, width: 200, height: 600 }, zoom, visible });
  async function open(previewId: string) {
    await api.previewOpen({ previewId, url: `https://example.invalid/${previewId}` });
    const v = [...views].at(-1);
    assert.ok(v);
    return v;
  }
  return { win, host, views, api, errors, show, open };
}

test("两页分别缩放、隐藏和截图，打开菜单全挡住，关闭一页不影响另一页", async () => {
  const { host, views, api, show, open } = setup();
  const a = await open("a"),
    b = await open("b");
  await show("a", 0, true, 0.75);
  await show("b", 200, true, 1.25);
  assert.ok(!a.visible && !b.visible);
  host.layer(false);
  assert.ok(a.visible && b.visible);
  assert.deepEqual([a.webContents.zoom, b.webContents.zoom], [0.75, 1.25]);
  const shot = (previewId: string) => api.previewShot({ previewId });
  assert.equal(
    Buffer.from((await shot("a")).data, "base64").toString(),
    "https://example.invalid/a",
  );
  await show("b", 200, false);
  assert.ok(a.visible && !b.visible);
  await assert.rejects(shot("b"), /preview_hidden/);
  await show("b", 200);
  const pending = shot("b");
  host.layer(true);
  assert.ok(!a.visible && !b.visible);
  await assert.rejects(pending, /preview_hidden/);
  await assert.rejects(shot("a"), /preview_hidden/);
  host.layer(false);
  await api.previewClose({ previewId: "a" });
  assert.ok(a.webContents.closed && b.visible);
  assert.equal(views.size, 1);
  host.close();
  assert.ok(b.webContents.closed);
  assert.equal(views.size, 0);
});
test("重叠、越界、窗口缩小逐页裁剪，崩溃和重载都释放原生视图", async () => {
  const { win, host, views, errors, show, open } = setup();
  const a = await open("a"),
    b = await open("b");
  host.layer(false);
  await show("a", -20);
  await show("b", 140);
  assert.deepEqual(a.bounds, { x: 0, y: 48, width: 180, height: 552 });
  assert.deepEqual(b.bounds, { x: 180, y: 48, width: 160, height: 552 });
  win.size = [150, 500];
  win.emit("resize");
  assert.ok(a.visible && !b.visible);
  win.size = [800, 500];
  win.emit("resize");
  a.webContents.emit("render-process-gone");
  assert.deepEqual(errors, ["preview_crashed"]);
  assert.ok(a.webContents.closed && b.visible);
  assert.equal(b.bounds.x, 140);
  host.close();
  assert.equal(views.size, 0);
  await open("a");
  assert.equal(views.size, 1);
  host.close();
});
test("同时最多显示四页，拒绝第五页不影响原来四页，隐藏一页后可继续", async () => {
  const { host, views, show, open } = setup();
  host.layer(false);
  for (let i = 0; i < 4; i++) {
    await open(String(i));
    await show(String(i), i * 200);
  }
  const fifth = await open("4");
  await assert.rejects(show("4", 800), /preview_visible_limit/);
  assert.equal([...views].filter((v) => v.visible).length, 4);
  assert.equal(fifth.visible, false);
  await show("2", 400, false);
  await show("4", 800);
  assert.ok(fifth.visible);
  assert.equal([...views].filter((v) => v.visible).length, 4);
  host.close();
});

test("隐藏页面五分钟后休眠、重建保留任务，同一时间至多五个原生视图", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { host, views, api, show } = setup();
  host.layer(false);
  for (let i = 0; i < 9; i++) {
    const previewId = String(i);
    await api.previewOpen({ taskId: "one", previewId, url: `http://localhost/page${i}` });
    if (i < 4) await show(previewId, i * 200);
    assert.ok(views.size <= 5);
  }
  assert.equal(views.size, 5);
  await assert.rejects(
    api.previewOpen({ taskId: "two", previewId: "0", url: "http://localhost/" }),
    /expired/,
  );
  assert.equal((await api.previewList({ taskId: "two" })).tabs.length, 0);
  await show("2", 400, false);
  ctx.mock.timers.tick(10_000);
  assert.equal(views.size, 5);
  ctx.mock.timers.tick(290_001);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(views.size, 3);
  const before = await api.previewList({ taskId: "one" });
  assert.equal(before.tabs.length, 9);
  assert.equal(before.tabs.filter((p) => p.phase === "sleep").length, 6);
  await api.previewAct({ previewId: "2", action: "restore" });
  await show("2", 400);
  assert.equal(views.size, 4);
  assert.equal((await api.previewList({ taskId: "one" })).tabs[2]?.url, "http://localhost/page2");
  host.deleted("one");
  assert.equal(views.size, 0);
  await host.close();
});
test("同任务共用身份但不共用倍率，隐私、长期、不同任务各自隔离", async () => {
  const { api, host, views, show } = setup();
  host.layer(false);
  async function open(previewId: string, taskId: string, identity?: string) {
    await api.previewOpen({ taskId, previewId, url: "http://localhost/", identity });
    const wc = [...views].at(-1)?.webContents;
    assert.ok(wc);
    return wc;
  }
  const a = await open("a", "1"),
    b = await open("b", "1");
  await show("a", 0, true, 0.75);
  await show("b", 200, true, 1.25);
  assert.equal(a.session, b.session);
  assert.deepEqual([a.emulatedZoom, b.emulatedZoom], [0.75, 1.25]);
  assert.notEqual((await open("c", "2")).session, a.session);
  assert.notEqual((await open("d", "1", "private")).session, a.session);
  const { items } = await api.previewProfile({ action: "create", name: "Work" });
  const identity = items[0]?.id;
  assert.ok(identity);
  await assert.rejects(api.previewProfile({ action: "create", name: "ＷＯＲＫ" }), /duplicate/);
  const work = await open("e", "1", identity);
  assert.notEqual(work.session, a.session);
  await api.previewProfile({ action: "remove", identity });
  assert.equal(work.closed, true);
  await assert.rejects(open("f", "1", identity), /missing/);
  await host.close();
});

test("站点权限只给可见主页面一次，上传列目标和文件，跨站和未知文件名须确认，被改或隐藏后不放行", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "本机测试.txt");
  await writeFile(file, "test");
  const { host, views, api, show } = setup();
  host.layer(false);
  const url = "http://127.0.0.1:6240/";
  await api.previewOpen({ previewId: "a", taskId: "task", url });
  await show("a", 0);
  const wc = [...views][0]?.webContents;
  assert.ok(wc);
  const frame = {};
  Reflect.set(wc, "mainFrame", frame);
  const session = wc.session as {
    permission: (
      wc: unknown,
      permission: string,
      answer: (ok: boolean) => void,
      details: object,
    ) => void;
    webRequest: { before: (details: object, cb: (answer: { cancel?: boolean }) => void) => void };
  };
  const prompts: string[] = [];
  let onConfirm = async () => {};
  const ask = t.mock.method(
    Object.assign(dialog, {
      showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
    }),
    "showMessageBox",
    async (_win: unknown, options: { message: string; detail: string }) => {
      prompts.push(`${options.message} ${options.detail}`);
      await onConfirm();
      return { response: 1, checkboxChecked: false };
    },
  );
  const permission = (type: string, main = true) =>
    new Promise<boolean>((answer) =>
      session.permission(wc, type, answer, {
        requestingUrl: url,
        isMainFrame: main,
        mediaTypes: ["audio", "video"],
      }),
    );
  const upload = (target = url, parts: object[] = [{ file }]) =>
    new Promise<boolean>((resolve) =>
      session.webRequest.before(
        {
          url: target,
          webContents: wc,
          frame,
          resourceType: "xhr",
          method: "POST",
          uploadData: parts,
        },
        ({ cancel }) => resolve(!cancel),
      ),
    );
  assert.equal(await permission("notifications"), false);
  assert.equal(await permission("geolocation", false), false);
  assert.equal(ask.mock.callCount(), 0);
  assert.equal(await permission("media"), true);
  assert.match(prompts[0] ?? "", /麦克风、摄像头.*127.0.0.1:6240/);
  assert.equal(await upload(), true);
  assert.match(prompts[1] ?? "", /127.0.0.1:6240\n本机测试.txt/);
  assert.equal(await upload(), true);
  assert.equal(ask.mock.callCount(), 2);
  assert.equal(await upload("http://127.0.0.1:6241/"), true);
  assert.match(prompts[2] ?? "", /6241/);
  assert.equal(await upload(url, [{ blobUUID: "test" }]), true);
  assert.equal(await upload(url, [{ blobUUID: "test" }]), true);
  assert.equal(ask.mock.callCount(), 4);
  assert.match(prompts[3] ?? "", /无法识别文件名/);
  await writeFile(file, "modified");
  onConfirm = async () => writeFile(file, "changed");
  assert.equal(await upload(), false);
  onConfirm = async () => host.layer(true);
  assert.equal(await permission("geolocation"), false);
  assert.equal(await upload(), false);
  await host.close();
});

test("登录期间的状态不给渲染层传回认证参数，长期身份不能冒充内置身份", async () => {
  const { api, host } = setup();
  await assert.rejects(api.previewProfile({ action: "create", name: "任务临时身份" }));
  const state = await api.previewOpen({
    taskId: "a",
    previewId: "p",
    url: "http://localhost/oauth?code=sample#fragment",
  });
  assert.equal(state.controller, "user");
  assert.equal(state.url, "http://localhost/oauth");
  assert.equal(JSON.stringify(await api.previewList({ taskId: "a" })).includes("sample"), false);
  await host.close();
});
test("告警回收空闲页，五个都在用时保留草稿、播放及下载", async () => {
  const { api, host, views } = setup();
  host.layer(false);
  const open = (id: string) =>
    api.previewOpen({ taskId: "t", previewId: id, url: "http://localhost/" });
  for (const i of ["a", "b", "c", "d", "e"]) await open(i);
  const [a, b, ...rest] = [...views];
  assert.ok(a && b);
  a.webContents.emit("media-started-playing");
  for (const v of [b, ...rest]) Reflect.set(v.webContents, "dirty", true);
  await assert.rejects(open("f"), /limit/);
  assert.equal(views.size, 5);
  Reflect.set(b.webContents, "dirty", false);
  host.pressure();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(a.webContents.closed !== true && b.webContents.closed);
  assert.equal(views.size, 4);
  a.webContents.emit("media-paused");
  host.pressure();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(views.size, 3);
  await host.close();
});
test("手动打开的外部网页可切换开发者工具且不依赖用户名或登录模式", async () => {
  const { api, host, views, show } = setup();
  host.layer(false);
  const previewId = "external";
  await api.previewOpen({ previewId, url: "https://site.invalid/payment", taskId: "task" });
  await show(previewId, 0);
  const wc = [...views][0]?.webContents;
  assert.ok(wc);
  const toggle = () => api.previewAct({ previewId, action: "devtools" });
  await toggle();
  assert.equal(Reflect.get(wc, "tools"), true);
  await toggle();
  assert.equal(Reflect.get(wc, "tools"), false);
  await host.close();
});
test("下载页隐藏时经内存告警仍存活，完成后可释放", async () => {
  const { host, api, show, views } = setup();
  host.layer(false);
  const previewId = "download",
    url = "http://localhost/sample";
  await api.previewOpen({ previewId, taskId: "sample", url });
  await show(previewId, 0);
  const view = [...views][0];
  assert.ok(view);
  const item = Object.assign(new EventEmitter(), {
    getURL: () => url,
    getFilename: () => "demo.txt",
    getTotalBytes: () => 512,
    getReceivedBytes: () => 16,
    setSaveDialogOptions() {},
    cancel() {},
  });
  Object.assign(dialog, { showMessageBoxSync: () => 1 });
  (view.webContents.session as EventEmitter).emit(
    "will-download",
    {
      preventDefault() {
        assert.fail("unexpected rejection");
      },
    },
    item,
    view.webContents,
  );
  await show(previewId, 0, false);
  host.pressure();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(views.size, 1);
  item.emit("done", {}, "completed");
  host.pressure();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(views.size, 0);
  await host.close();
});
