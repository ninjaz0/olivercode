import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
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
      export const protocol={},dialog={};
      export const session={fromPartition:()=>Object.assign(new EventEmitter(),{
        webRequest:{onBeforeRequest(){}}, setPermissionCheckHandler(){},setPermissionRequestHandler(){},
        setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){},setSpellCheckerEnabled(){}
      })};
      export class WebContentsView{
        constructor(options){this.webContents.session=options.webPreferences.session;Object.defineProperty(this.webContents,"zoom",{get:()=>this.webContents.session.zoom})}
        setBounds(r){this.bounds=r}
        setVisible(v){this.visible=v}
        getVisible(){return this.visible}
        webContents=Object.assign(new EventEmitter(),{
          setWindowOpenHandler(){},async loadURL(url){this.url=url},
          getURL(){return this.url},getTitle(){return ""},isLoading(){return false},
          navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
          isDestroyed(){return !!this.closed},close(){this.closed=true;this.emit("destroyed")},
          setZoomFactor(z){this.session.zoom=z},
          async capturePage(){return {isEmpty:()=>false,toPNG:()=>Buffer.from(this.url)}}
        })
      }
    `),
      };
    return next(name, context);
  },
});
const { createPreview } = await import("../src/preview.ts");
hook.deregister();

type View = {
  visible: boolean;
  bounds: Rect;
  webContents: EventEmitter & { zoom: number; closed: boolean };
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
