import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { BrowserAction, BrowserReply } from "@olivercode/contracts";
import { type ElectronApplication, expect, type Page } from "@playwright/test";

export function socketFixture(server: ReturnType<typeof createServer>) {
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (req.url !== "/socket" || !key) return socket.destroy();
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.on("error", () => socket.destroy());
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    socket.end(Buffer.from([0x81, 2, 111, 107, 0x88, 0]));
  });
}
export async function localSite(run: (url: string, requests: string[]) => Promise<void>) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? "");
    if (req.url === "/api") {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
      });
      req.on("end", () => {
        requests.push(`POST ${data}`);
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    if (req.url?.startsWith("/missing")) {
      res.writeHead(503);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store" });
    res.end(`<!doctype html><meta charset="utf-8"><title>本机测试</title>
   <h1>测试菜单</h1><form id="entry"><input type=text name="note" placeholder="备注">
   <select name="杯型"><option value="s">小</option><option value="l">大</option></select>
   <input type=checkbox name="加冰"><button type=submit>提交</button></form>
   <script>if(location.pathname==="/test"){const socket=new WebSocket("ws://"+location.host+"/socket");socket.onmessage=e=>document.body.dataset.hot=e.data}
   entry.onsubmit=e=>{e.preventDefault();console.error("表单自检");fetch('/api',{method:'POST',body:entry.note.value+":"+entry.elements["杯型"].value+":"+entry.elements["加冰"].checked});fetch('/missing?secret=sample')};</script>
   ${req.url === "/login/payment" ? '<input type=password value="fixture-only"><iframe src="/embedded" width="50" height="20"></iframe>' : ""}
   <button onclick="document.querySelector('h1').innerText='你好';fetch('/sent').catch(()=>{});">展开</button>
   <button onclick="document.title='已操作'">确认付款</button>
   <button onclick="if(confirm('继续？'))document.title='已确认'">弹出确认</button>
   <button onclick="alert('提示')">提示</button>
   <p>模拟网页资料</p><div style="height:2300px"></div>`);
  });
  socketFixture(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing_address");
    await run(`http://127.0.0.1:${address.port}/`, requests);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
function contents(desktop: ElectronApplication, url: string, expression: string) {
  return desktop.evaluate(
    ({ webContents }, [url, expression]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
      if (!wc || !expression || wc.isLoading()) return null;
      return wc.executeJavaScript(expression);
    },
    [url, expression],
  );
}
export async function measure(desktop: ElectronApplication, page: Page, url: string) {
  const metrics = () =>
    desktop.evaluate(({ app, webContents, screen }, url) => {
      const pages = webContents.getAllWebContents().filter((w) => w.getURL().startsWith(url));
      const ids = new Set(pages.map((w) => w.getOSProcessId()));
      const all = app.getAppMetrics();
      return {
        live: pages.length,
        processes: ids.size,
        loaded: pages.filter((w) => !w.isLoading()).length,
        rendererMiB: Math.round(
          all.filter((m) => ids.has(m.pid)).reduce((n, v) => n + v.memory.workingSetSize, 0) / 1024,
        ),
        totalMiB: Math.round(all.reduce((n, v) => n + v.memory.workingSetSize, 0) / 1024),
        scales: screen.getAllDisplays().map((s) => s.scaleFactor),
      };
    }, url);
  const open = (n: number, identity = "task") =>
    page.evaluate(
      ({ url, n, identity }) =>
        window.olivercode.shell.previewOpen({
          previewId: `test${n}`,
          url: url + n,
          taskId: "memory",
          identity,
        }),
      { url, n, identity },
    );
  const bounds = (n: number, visible: boolean, zoom = 1) =>
    page.evaluate(
      ({ n, visible, zoom }) =>
        window.olivercode.shell.previewBounds({
          previewId: `test${n}`,
          visible,
          zoom,
          bounds: {
            x: 4 + (n % 2) * 355,
            y: 45 + Math.floor(n / 2) * 258,
            width: 350,
            height: 250,
          },
        }),
      { n, visible, zoom },
    );
  const list = () => page.evaluate(() => window.olivercode.shell.previewList({ taskId: "memory" }));
  const wait = async (n: number) => {
    await expect.poll(async () => (await metrics()).loaded, { timeout: 7500 }).toBe(n);
    console.log("驻留测量", await metrics());
  };
  await wait(0);
  await open(0);
  await bounds(0, true, 1.25);
  await wait(1);
  expect(
    await contents(desktop, `${url}0`, "localStorage.setItem('test','shared');innerWidth"),
  ).toBe(280);
  await open(1);
  await bounds(1, true);
  await expect
    .poll(() => contents(desktop, `${url}1`, "[localStorage.getItem('test'),innerWidth]"))
    .toEqual(["shared", 350]);
  await bounds(0, true, 1.5);
  await expect.poll(() => contents(desktop, `${url}0`, "innerWidth")).toBe(233);
  expect(await contents(desktop, `${url}1`, "innerWidth")).toBe(350);
  await open(2, "private");
  await bounds(2, true);
  await expect
    .poll(() => contents(desktop, `${url}2`, "[localStorage.getItem('test'),innerWidth]"))
    .toEqual([null, 350]);
  await open(3);
  await bounds(3, true);
  // Reposition across real displays when available. Always exercise the resize/move path.
  console.log(
    "真窗口",
    await desktop.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error();
      const before = win.getBounds();
      const second = screen
        .getAllDisplays()
        .find((d) => d.id !== screen.getDisplayMatching(before).id)?.workArea;
      const point = second ?? before;
      win.setBounds({ x: point.x + 5, y: point.y + 5, width: 1120, height: 680 });
      const result = {
        movedBetweenDisplays: !!second,
        views: win.contentView.children.map((v) => v.getBounds()),
      };
      win.setBounds(before);
      return result;
    }),
  );
  await open(4);
  await expect(bounds(4, true)).rejects.toThrow();
  await wait(5);
  for (let n = 5; n < 9; n++) {
    await open(n);
    expect((await list()).tabs.filter((t) => t.phase === "live")).toHaveLength(5);
  }
  await wait(5);
  for (let n = 0; n < 4; n++) await bounds(n, false);
  await desktop.evaluate(() => {
    const child = Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess;
    child.emit("message", {
      type: "push",
      push: {
        service: "health",
        event: {
          type: "changed",
          state: {
            active: true,
            power: { locked: false, battery: false },
            reading: { at: Date.now(), warnings: ["memory"] },
          },
        },
      },
    });
  });
  await wait(0);
  const sleeping = await list();
  expect(sleeping.tabs).toHaveLength(9);
  expect(sleeping.tabs.every((t) => t.phase === "sleep")).toBe(true);
  await page.evaluate(() =>
    window.olivercode.shell.previewAct({ previewId: "test0", action: "restore" }),
  );
  await bounds(0, true);
  await expect
    .poll(() => contents(desktop, `${url}0`, "[localStorage.getItem('test')]"))
    .toEqual(["shared"]);
  await page.evaluate(() =>
    window.olivercode.shell.previewAct({ previewId: "test0", action: "detach" }),
  );
  await expect
    .poll(() => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(2);
  await page.evaluate(() =>
    window.olivercode.shell.previewAct({ previewId: "test0", action: "detach" }),
  );
  await expect
    .poll(() => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(1);
  for (let n = 0; n < 9; n++)
    await page.evaluate((n) => window.olivercode.shell.previewClose({ previewId: `test${n}` }), n);
}
export async function editPage(desktop: ElectronApplication, page: Page, url: string) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const address = page.getByRole("textbox", { name: "网页地址" });
  url += "login/payment";
  await address.fill(url);
  await address.press("Enter");
  await expect.poll(() => contents(desktop, url, "document.title")).toBe("本机测试");
  const mask = await page.evaluate(async () => {
    const { engine, shell } = window.olivercode;
    const reply = await engine.request({ type: "tasks" });
    if (reply.type !== "tasks" || !reply.tasks[0]) throw new Error();
    const list = await shell.previewList({ taskId: reply.tasks[0].taskId });
    if (!list.active) throw new Error();
    const frame = await shell.previewFreeze({ previewId: list.active });
    const field = frame.elements.find((e) => e.name === "密码或验证码");
    if (!field) throw new Error("missing_password");
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0))], { type: "image/png" }),
    );
    const ctx = new OffscreenCanvas(frame.width, frame.height).getContext("2d");
    if (!ctx) throw new Error();
    ctx.drawImage(bitmap, 0, 0, frame.width, frame.height);
    bitmap.close();
    const { x, y, width, height } = field.box;
    return {
      leaked: JSON.stringify(frame.elements).includes("fixture-only"),
      pixel: Array.from(ctx.getImageData(x + width / 2, y + height / 2, 1, 1).data),
    };
  });
  expect(mask).toEqual({ leaked: false, pixel: [46, 46, 46, 255] });
  await button("点一处让它改").click();
  const select = page.getByRole("combobox", { name: "选择要改的地方" });
  await select.selectOption({ label: "h1 · 测试菜单" });
  await button("试样式").click();
  const font = page.getByRole("slider", { name: /字号/ });
  await font.fill("42");
  const style = () => contents(desktop, url, "document.querySelector('h1').style.fontSize");
  await expect.poll(style).toBe("42px");
  await button("恢复原来大小").click();
  await expect.poll(style).toBe("");
  await button("更多网页操作").click();
  await button("在网页上画").click();
  await button("打码").click();
  const canvas = page.locator(".web-frame canvas");
  await expect(canvas).toBeVisible();
  await canvas.dragTo(canvas, {
    sourcePosition: { x: 18, y: 18 },
    targetPosition: { x: 81, y: 59 },
  });
  await button("撤销").click();
  await page.keyboard.press("Escape");
  await button("录屏").click();
  await expect(page.getByText("1s", { exact: true })).toBeVisible();
  await button("停止录屏").click();
  const replay = page.getByRole("dialog", { name: "回放网页录屏" });
  await expect(replay).toBeVisible();
  const video = replay.locator("video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
  await button("丢弃").click();
  await expect(replay).toBeHidden();
  await button("更多网页操作").click();
  await button("在这里重新登录").click();
  await expect(button("截图发给它")).toBeEnabled();
  await button("结束登录").click();
  await expect(button("截图发给它")).toBeEnabled();
}

type RunningTask = { taskId: string; turnId: string };
async function running(desktop: ElectronApplication, page: Page, task: RunningTask, offset = 0) {
  const seq = await page.evaluate(async () => {
    const events = await window.olivercode.engine.request({ type: "events", after: 0, limit: 1 });
    if (events.type !== "events") throw new Error();
    return events.latestSeq + 1;
  });
  await desktop.evaluate(
    (_, { task, seq }) => {
      const child = Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess;
      child.emit("message", {
        type: "push",
        push: {
          service: "engine",
          event: {
            type: "task",
            at: Date.now(),
            seq,
            task: { ...JSON.parse(task), state: "running" },
          },
        },
      });
    },
    { task: JSON.stringify(task), seq: seq + offset },
  );
}
// Requests overlap, so one lasting hook sorts the replies. Replacing and restoring it
// per request would let the first reply remove the hook the second still waits on.
function askPage(desktop: ElectronApplication, scope: RunningTask, operation: BrowserAction) {
  return desktop.evaluate(
    async (_, { request, id }) => {
      const child = Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess;
      type Waiting = Map<string, (reply: BrowserReply | null) => void>;
      let waiting = Reflect.get(child, "testReplies") as Waiting | undefined;
      if (!waiting) {
        const replies: Waiting = new Map();
        const post = child.postMessage;
        child.postMessage = (value, transfer) => {
          const done = value?.type === "webResult" ? replies.get(value.id) : undefined;
          if (!done) return post.call(child, value, transfer);
          replies.delete(value.id);
          done(value.reply ?? null);
        };
        Reflect.set(child, "testReplies", replies);
        waiting = replies;
      }
      const reply = new Promise<BrowserReply | null>((resolve) => waiting.set(id, resolve));
      child.emit("message", { type: "webCall", request, id });
      return reply;
    },
    { id: randomUUID(), request: { taskId: scope.taskId, turnId: scope.turnId, operation } },
  );
}
// Two tasks testing their pages at once is the normal way to work here.
export async function sideBySide(desktop: ElectronApplication, page: Page, url: string) {
  const first = await page.evaluate(async () => {
    const reply = await window.olivercode.engine.request({ type: "tasks" });
    if (reply.type !== "tasks" || !reply.tasks[0]) throw new Error();
    return reply.tasks[0];
  });
  const second = { ...first, taskId: `${first.taskId}-second`, turnId: `${first.turnId}-second` };
  await running(desktop, page, first);
  // Each event needs its own number: the app drops one it has already seen.
  await running(desktop, page, second, 1);
  const opened = await Promise.all(
    [first, second].map((task) => askPage(desktop, task, { action: "open", url })),
  );
  for (const reply of opened) expect(reply?.untrusted).toContain("opened");
  const names = async (task: RunningTask) => {
    const reply = await askPage(desktop, task, { action: "snapshot" });
    expect(reply?.error).toBeUndefined();
    return JSON.parse(reply?.untrusted ?? "{}").items as { name: string; ref: string }[];
  };
  const [one, two] = [await names(first), await names(second)];
  const note = one.find((i) => i.name === "备注")?.ref ?? "";
  expect(
    (await askPage(desktop, first, { action: "fill", ref: note, text: "只在第一个任务" }))?.error,
  ).toBeUndefined();
  // One task's reference means nothing in the other's page.
  expect((await askPage(desktop, second, { action: "read", ref: note }))?.error).toBe("changed");
  expect(two.some((i) => i.name === "备注")).toBe(true);
  expect((await askPage(desktop, first, { action: "close" }))?.error).toBeUndefined();
  expect((await askPage(desktop, second, { action: "snapshot" }))?.error).toBeUndefined();
}
// Inject only the fake worker's task event and private tool message. The real
// main-process checks, WebContents, view events and session policy still run.
export async function assist(
  desktop: ElectronApplication,
  page: Page,
  url: string,
  requests: string[],
) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const address = page.getByRole("textbox", { name: "网页地址" });
  await address.fill(url);
  await address.press("Enter");
  await expect.poll(() => contents(desktop, url, "document.title")).toBe("本机测试");
  const task = await page.evaluate(async () => {
    const reply = await window.olivercode.engine.request({ type: "tasks" });
    if (reply.type !== "tasks" || !reply.tasks[0]) throw new Error();
    return reply.tasks[0];
  });
  const { taskId, turnId } = task;
  const previewId = await page.evaluate(
    async (taskId) => (await window.olivercode.shell.previewList({ taskId })).tabs[0]?.previewId,
    taskId,
  );
  if (!previewId) throw new Error("missing");
  await running(desktop, page, task);
  const call = (operation: BrowserAction) => askPage(desktop, { taskId, turnId }, operation);
  expect((await call({ action: "status" }))?.error).toBe("denied");
  await contents(desktop, url, "localStorage.setItem('before','human')");
  const human = url;
  url += "test";
  // The product owns JavaScript dialogs on this view. Disable Playwright auto-dismiss.
  desktop.context().on("dialog", () => {});
  await desktop.evaluate(({ dialog }) => {
    // The fixture normally answers all native panels immediately. Let Chromium
    // wait for our real Page.handleJavaScriptDialog command on this fake site.
    dialog.showMessageBox = async (win, opts?: Electron.MessageBoxOptions) => {
      const options = opts ?? (win as Electron.MessageBoxOptions);
      if (options.message === "继续？" || options.message === "提示") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2200);
          options.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
      return { response: 1, checkboxChecked: false };
    };
  });
  const opening = call({ action: "open", url });
  await expect(button("本任务允许此网站")).toBeVisible();
  await button("本任务允许此网站").click();
  expect(await opening).toMatchObject({ untrusted: expect.stringContaining("opened") });
  await expect(address).toHaveValue(human.replace(/^http:\/\/(.*)\/$/, "$1"));
  expect(await contents(desktop, url, "localStorage.getItem('before')")).toBeNull();
  console.log(
    "后台视口",
    await contents(desktop, url, "[innerWidth,innerHeight,document.visibilityState]"),
  );
  const pages = await call({ action: "list" });
  const tabs = JSON.parse(pages?.untrusted ?? "{}").items as {
    id: string;
    site: string;
    active: boolean;
  }[];
  expect(tabs.some((t) => t.id === previewId && !t.active)).toBe(true);
  expect(tabs.filter((t) => t.active)).toHaveLength(1);
  expect(tabs.every((t) => t.site === new URL(url).origin)).toBe(true);
  const background = await call({ action: "snapshot" });
  expect(background?.error).toBeUndefined();
  expect(background?.untrusted).toContain("展开");
  await expect.poll(() => contents(desktop, url, "document.body.dataset.hot")).toBe("ok");
  const hiddenShot = await call({ action: "shot" });
  expect(hiddenShot?.error).toBeUndefined();
  expect(hiddenShot?.jpeg).toBeTruthy();
  const recording = call({ action: "record", keys: true });
  await expect(page.getByText("允许 AI 录制这个网页？")).toBeVisible();
  await button("允许这次").click();
  expect((await recording)?.untrusted).toContain('"recording":true');
  await expect(page.getByText("1s", { exact: true })).toBeVisible();
  expect((await call({ action: "stopRecord" }))?.untrusted).toContain('"recording":false');
  await expect(page.getByRole("dialog", { name: "回放网页录屏" })).toBeVisible();
  await button("丢弃").click();
  await button("查看网页").click();
  await expect(button("我来操作")).toBeVisible();
  await expect
    .poll(() => contents(desktop, url, "innerWidth>120&&innerWidth<1000&&innerHeight>240"))
    .toBe(true);
  const read = async () => {
    const data = await call({ action: "snapshot" });
    if (!data || data.error) throw new Error(`snapshot ${data?.error}`);
    const { items } = JSON.parse(data.untrusted) as { items: { name: string; ref: string }[] };
    return (name: string) => {
      const ref = items.find((i) => i.name === name)?.ref;
      if (!ref) throw new Error(`missing ${name}`);
      return ref;
    };
  };
  let ref = await read();
  expect((await call({ action: "read", ref: ref("展开") }))?.untrusted).toContain("展开");
  expect((await call({ action: "fill", ref: ref("备注"), text: "拿铁" }))?.untrusted).toContain(
    "ok",
  );
  expect(await contents(desktop, url, "document.querySelector('input').value")).toBe("拿铁");
  ref = await read();
  expect((await call({ action: "click", ref: ref("展开") }))?.untrusted).toContain("ok");
  expect((await call({ action: "wait", text: "你好", ms: 1000 }))?.untrusted).toContain("true");
  await expect.poll(() => requests.includes("/sent")).toBe(true);
  ref = await read();
  expect((await call({ action: "select", ref: ref("杯型"), value: "l" }))?.untrusted).toContain(
    "ok",
  );
  expect((await call({ action: "check", ref: ref("加冰"), checked: true }))?.untrusted).toContain(
    "ok",
  );
  expect((await call({ action: "hover", ref: ref("提交") }))?.untrusted).toContain("ok");
  expect((await call({ action: "submit", ref: ref("提交") }))?.untrusted).toContain("ok");
  await expect.poll(() => requests).toContain("POST 拿铁:l:true");
  await expect
    .poll(async () => (await call({ action: "console" }))?.untrusted)
    .toContain("表单自检");
  await expect.poll(async () => (await call({ action: "requests" }))?.untrusted).toContain("503");
  expect((await call({ action: "requests" }))?.untrusted).not.toContain("sample");
  expect((await call({ action: "key", ref: ref("备注"), key: "Backspace" }))?.untrusted).toContain(
    "ok",
  );
  expect(await contents(desktop, url, "entry.note.value")).toBe("拿");
  for (const [name, kind] of [
    ["弹出确认", "confirm"],
    ["提示", "alert"],
  ] as const) {
    expect((await call({ action: "click", ref: ref(name) }))?.untrusted).toContain(kind);
    const answered = await call({ action: "dialog", accept: true });
    expect(answered?.error, kind).toBeUndefined();
    expect(answered?.untrusted).toContain("ok");
  }
  expect(await contents(desktop, url, "document.title")).toBe("已确认");
  expect((await call({ action: "shot" }))?.jpeg).toBeTruthy();
  const mouse = (type: string, where: string) =>
    desktop.evaluate(
      ({ webContents }, [url, type]) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
        wc?.emit("before-mouse-event", {}, { type });
      },
      [where, type],
    );
  await mouse("mouseMove", url);
  await mouse("mouseDown", human);
  expect((await call({ action: "status" }))?.error).toBeUndefined();
  const waiting = call({ action: "wait", text: "不会出现", ms: 2000 });
  await page.waitForTimeout(180);
  await mouse("mouseDown", url);
  expect((await waiting)?.error).toBe("taken");
  await expect(button("我来操作")).toBeHidden();
  expect((await call({ action: "status" }))?.error).toBe("denied");
  await page.locator(".web-activity").getByRole("button", { name: "继续", exact: true }).click();
  await expect(button("我来操作")).toBeVisible();
  ref = await read();
  await contents(
    desktop,
    url,
    "const btn=document.querySelector('button');btn.replaceWith(btn.cloneNode(true))",
  );
  expect((await call({ action: "click", ref: ref("提交") }))?.error).toBe("changed");
  const other = new URL(human);
  other.hostname = "[::ffff:127.0.0.1]";
  const refused = call({ action: "navigate", url: other.href });
  await button("不允许").click();
  expect((await refused)?.error).toBe("denied");
  expect(await contents(desktop, other.href, "document.title")).toBeNull();
  const remote = call({ action: "navigate", url: other.href });
  await button("允许这次").click();
  expect((await remote)?.untrusted).toContain("ok");
  ref = await read();
  expect((await call({ action: "fill", ref: ref("备注"), text: "测试内容" }))?.untrusted).toContain(
    "ok",
  );
  const payment = call({ action: "click", ref: ref("确认付款") });
  await expect(page.locator(".web-activity")).toContainText("确认付款");
  await expect(page.locator(".web-activity")).toContainText("测试内容");
  await button("不允许").click();
  expect((await payment)?.error).toBe("denied");
  expect(await contents(desktop, other.href, "document.title")).toBe("本机测试");
  const altered = call({ action: "click", ref: ref("确认付款") });
  await expect(page.locator(".web-activity")).toContainText("测试内容");
  await contents(desktop, other.href, "entry.note.value='发生变化'");
  await button("允许这次").click();
  expect((await altered)?.error).toBe("changed");
  expect(await contents(desktop, other.href, "document.title")).toBe("本机测试");
  const approved = call({ action: "click", ref: ref("确认付款") });
  await button("允许这次").click();
  expect((await approved)?.untrusted).toContain("ok");
  expect(await contents(desktop, other.href, "document.title")).toBe("已操作");
  await button("停止操作").click();
  expect((await call({ action: "status" }))?.error).toBe("denied");
  await page.locator(".web-activity").getByRole("button", { name: "继续", exact: true }).click();
  await expect(button("我来操作")).toBeVisible();
  // A login page on this computer is the user's own work: it can be tested.
  expect((await call({ action: "navigate", url: `${human}login/payment` }))?.untrusted).toContain(
    "ok",
  );
  ref = await read();
  expect(
    (await call({ action: "fill", ref: ref("密码或验证码"), text: "test-only" }))?.untrusted,
  ).toContain("ok");
  const outside = call({ action: "navigate", url: `${other.href}login/payment` });
  await button("允许这次").click();
  expect((await outside)?.error).toBe("login");
  expect((await call({ action: "snapshot" }))?.error).toBe("denied");
}

export async function scaled(desktop: ElectronApplication, page: Page, url: string, scale: number) {
  const bounds = { x: 160, y: 145, width: 400, height: 320 };
  const previewId = "scaled";
  await page.evaluate(
    async ({ url, previewId, bounds }) => {
      const { shell } = window.olivercode;
      await shell.previewOpen({ previewId, url, taskId: "dpi" });
      await shell.previewBounds({ previewId, bounds, visible: true, zoom: 1 });
    },
    { previewId, url, bounds },
  );
  const probe = () =>
    desktop.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win?.contentView.children.at(-1);
      if (!win || !view) throw new Error();
      return {
        visible: view.getVisible(),
        bounds: view.getBounds(),
        dpr: screen.getDisplayMatching(win.getBounds()).scaleFactor,
      };
    });
  const size = () => contents(desktop, url, "[innerWidth,innerHeight]");
  await expect.poll(size).toEqual([400, 320]);
  const dpr = await page.evaluate(() => devicePixelRatio);
  console.log("缩放系数", { requested: scale, dpr, view: await probe() });
  if (process.platform === "win32") expect(dpr).toBeCloseTo(scale, 1);
  expect((await probe()).bounds).toEqual(bounds);
  const screens = await desktop.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error();
    return screen
      .getAllDisplays()
      .map((d) => ({ id: d.id, x: d.workArea.x, y: d.workArea.y, scale: d.scaleFactor }));
  });
  for (const point of screens) {
    await desktop.evaluate(
      ({ BrowserWindow }, p) =>
        BrowserWindow.getAllWindows()[0]?.setBounds({
          x: p.x + 8,
          y: p.y + 8,
          width: 1080,
          height: 660,
        }),
      point,
    );
    await expect.poll(async () => (await probe()).bounds).toEqual(bounds);
    await expect.poll(size).toEqual([400, 320]);
  }
  // A renderer modal must hide every native child even before its next bounds IPC.
  await page.evaluate(() => {
    const layer = document.createElement("dialog");
    document.body.append(layer);
    layer.showModal();
  });
  await expect.poll(async () => (await probe()).visible).toBe(false);
  await page.evaluate(() => document.querySelector("dialog")?.remove());
  await expect.poll(async () => (await probe()).visible).toBe(true);
  await page.evaluate(
    (previewId) => window.olivercode.shell.previewClose({ previewId }),
    previewId,
  );
}

export async function identities(desktop: ElectronApplication, page: Page, url: string) {
  const taskId = "history";
  const source = `${url}article?query=sample#anchor`;
  const { items } = await page.evaluate(() =>
    window.olivercode.shell.previewProfile({ action: "create", name: "工作" }),
  );
  const id = items[0]?.id;
  if (!id) throw new Error("missing_identity");
  await expect(
    page.evaluate(() =>
      window.olivercode.shell.previewProfile({ action: "create", name: " 工作 " }),
    ),
  ).rejects.toThrow();
  await page.evaluate(
    (identity) => window.olivercode.shell.previewProfile({ action: "default", identity }),
    id,
  );
  const open = async (previewId: string, url: string, identity?: string) => {
    const result = await page.evaluate(
      async ({ taskId, previewId, url, identity }) => {
        const shell = window.olivercode.shell;
        const value = await shell.previewOpen({ taskId, previewId, url, identity });
        await shell.previewBounds({
          previewId,
          bounds: { x: 90, y: 120, width: 400, height: 300 },
          visible: true,
          zoom: 1,
        });
        return value;
      },
      { taskId, previewId, url, identity },
    );
    await expect.poll(() => contents(desktop, url, "document.title")).toBe("本机测试");
    return result;
  };
  const close = (previewId: string) =>
    page.evaluate((previewId) => window.olivercode.shell.previewClose({ previewId }), previewId);
  expect((await open("work", url)).identity).toBe(id);
  await expect(
    page.evaluate(() => window.olivercode.shell.previewRecordStart({ previewId: "work" })),
  ).rejects.toThrow();
  await contents(desktop, url, "localStorage.setItem('test','stored')");
  await close("work");
  await open("again", url);
  expect(await contents(desktop, url, "localStorage.getItem('test')")).toBe("stored");
  await page.evaluate(
    (identity) => window.olivercode.shell.previewProfile({ action: "clear", identity }),
    id,
  );
  await open("clean", url);
  expect(await contents(desktop, url, "localStorage.getItem('test')")).toBeNull();
  const profiles = await page.evaluate(
    (identity) => window.olivercode.shell.previewProfile({ action: "remove", identity }),
    id,
  );
  expect(profiles).toEqual({ current: "task", items: [] });
  await open("public", source);
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1;
  });
  const act = (action: "login" | "endLogin") =>
    page.evaluate(
      (action) => window.olivercode.shell.previewAct({ previewId: "public", action }),
      action,
    );
  expect(await contents(desktop, source, "window.open('/blocked')===null")).toBe(true);
  const pages = () =>
    page.evaluate(() => window.olivercode.shell.previewList({ taskId: "history" }));
  await expect.poll(async () => (await pages()).tabs[0]?.blockedPopup).toBe(new URL(url).origin);
  await page.evaluate(() =>
    window.olivercode.shell.previewAct({ previewId: "public", action: "dismissPopup" }),
  );
  await contents(
    desktop,
    source,
    `localStorage.setItem('opener','ok');document.body.insertAdjacentHTML('afterbegin','<a href="/sibling" target="_blank" style="position:fixed;left:0;top:0;width:80px;height:30px;z-index:2">打开</a><button style="position:fixed;left:100px;top:0;z-index:2" onclick="window.open(&quot;/signin&quot;,&quot;sign&quot;,&quot;width=500,height=400&quot;)">弹窗</button>')`,
  );
  const click = (x: number) =>
    desktop.evaluate(
      ({ webContents }, { url, x }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
        if (!wc) throw new Error("missing_page");
        wc.focus();
        for (const type of ["mouseDown", "mouseUp"] as const)
          wc.sendInputEvent({ type, button: "left", x, y: 10, clickCount: 1 });
      },
      { url: source, x },
    );
  await click(20);
  await expect
    .poll(() => contents(desktop, `${url}sibling`, "localStorage.getItem('opener')"))
    .toBe("ok");
  const sibling = (await pages()).tabs.find((t) => t.url === `${url}sibling`);
  expect(sibling?.identity).toBe("task");
  if (!sibling) throw new Error();
  await close(sibling.previewId);
  await click(115);
  await expect
    .poll(() =>
      contents(
        desktop,
        `${url}signin`,
        "[typeof window.olivercode,typeof process,window.open('/again')===null]",
      ),
    )
    .toEqual(["undefined", "undefined", true]);
  await desktop.evaluate(
    ({ BrowserWindow }, address) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL() === address)
        ?.close(),
    `${url}signin`,
  );
  await act("login");
  expect(
    (await page.evaluate(() => window.olivercode.shell.previewShot({ previewId: "public" }))).data
      .length,
  ).toBeGreaterThan(10);
  await act("endLogin");
  await expect
    .poll(() => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(1);
  await page.evaluate(() =>
    window.olivercode.shell.previewBounds({
      previewId: "public",
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      visible: false,
      zoom: 1,
    }),
  );
  await open("secret", `${url}private`, "private");
  await contents(desktop, `${url}private`, "localStorage.setItem('test','private')");
  await close("secret");
  await open("other", `${url}private`, "private");
  expect(await contents(desktop, `${url}private`, "localStorage.getItem('test')")).toBeNull();
}
export async function restored(
  desktop: ElectronApplication,
  page: Page,
  url: string,
  requests: string[],
) {
  const result = await page.evaluate(() =>
    window.olivercode.shell.previewList({ taskId: "history" }),
  );
  expect(result.tabs).toHaveLength(1);
  expect(result.tabs[0]).toMatchObject({
    phase: "restore",
    url: `${url}article`,
    identity: "task",
  });
  expect(requests).toEqual([]);
  const previewId = result.tabs[0]?.previewId;
  if (!previewId) throw new Error();
  await page.evaluate(
    (previewId) => window.olivercode.shell.previewAct({ previewId, action: "restore" }),
    previewId,
  );
  await expect.poll(() => contents(desktop, `${url}article`, "document.title")).toBe("本机测试");
  expect(requests).toContain("/article");
}
