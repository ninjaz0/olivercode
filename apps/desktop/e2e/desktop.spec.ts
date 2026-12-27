import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AppClient, Request, Task } from "@olivercode/contracts";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { processState } from "../../../packages/engine/test/process-state.ts";
import { childEnvironment, devDirectory } from "../src/config.ts";
import { fixture } from "./fixture.ts";

declare global {
  interface Window {
    olivercode: AppClient;
  }
}

const dir = resolve(import.meta.dirname, "..");
let app: ElectronApplication | undefined;
let profile: string;
let data: string;
let project: string;
let page: Page;
const errors: string[] = [];

async function launch(kind?: "engine" | "ui") {
  app = await _electron.launch({
    args: [kind ? await fixture(dir, data, kind) : dir],
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
  });
  const desktop = app;
  await desktop.evaluate(({ dialog }) => {
    // Never let a failing check strand CI behind a system sheet.
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showMessageBoxSync = () => 0;
  });
  page = await desktop.firstWindow();
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".win")).toBeVisible();
  await page.evaluate(() =>
    window.olivercode.settings.set({ notify: { system: false, inApp: false } }),
  );
  return desktop;
}
test.beforeEach(async () => {
  errors.length = 0;
  profile = randomUUID();
  data = devDirectory(dir, profile);
  project = await realpath(await mkdtemp(join(tmpdir(), "oc-project-")));
});
test.afterEach(async () => {
  if (app) await app.close();
  app = undefined;
  await Promise.all(
    [data, project].map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })),
  );
  expect(errors).toEqual([]);
});

const request = (input: Request) =>
  page.evaluate((message) => window.olivercode.engine.request(message), input);
async function task(): Promise<Task | undefined> {
  const result = await request({ type: "tasks" });
  if (result.type !== "tasks") throw new Error("wrong_response");
  return result.tasks[0];
}
async function create() {
  const { projectDir } = await page.evaluate(() =>
    window.olivercode.files.makeScratch({ name: "体验" }),
  );
  const file = join(projectDir, "模拟结果.txt");
  await writeFile(file, "原文\r\n");
  expect(await request({ type: "trust", projectDir, commandId: "trust" })).toMatchObject({
    status: "done",
  });
  expect(
    await request({
      type: "create",
      projectDir,
      commandId: "start",
      taskId: "task",
      agentId: "test",
      text: "更新介绍",
    }),
  ).toMatchObject({ status: "accepted" });
  await expect.poll(async () => (await task())?.state).toBe("awaiting_approval");
  expect(await readFile(file, "utf8")).toBe("原文\r\n");
  return file;
}
async function approve() {
  const conversation = await request({ type: "conversation", taskId: "task" });
  if (conversation.type !== "conversation") throw new Error("wrong_response");
  const entry = conversation.entries.find((entry) => entry.kind === "approval");
  if (entry?.kind !== "approval") throw new Error("missing_approval");
  const { turnId } = conversation.task;
  const option = entry.approval.options.find((o) => o.kind === "allow_once");
  if (!option) throw new Error("missing_option");
  const approve = {
    type: "approve",
    taskId: "task",
    requestId: entry.approval.requestId,
    optionId: option.optionId,
    commandId: "allow",
  } as const;
  expect(await request(approve)).toMatchObject({ status: "done" });
  await expect.poll(async () => (await task())?.state).toBe("completed");
  return turnId;
}
async function trace() {
  return readFile(join(data, "simulation-scratch", "trace"), "utf8");
}
async function checkStopped() {
  const pid = Number((await trace()).match(/^start (\d+)$/m)?.[1]);
  expect(pid).toBeGreaterThan(0);
  await expect.poll(() => processState(pid)).not.toBe("running");
}
async function quit(reason: "normal" | "power" | "session" = "normal") {
  if (!app) throw new Error("missing_app");
  const desktop = app;
  // Let Playwright disconnect the inspector once the native exit sequence finishes.
  await desktop.evaluate(({ app }) => {
    app.once("will-quit", (event) => {
      event.preventDefault();
      Reflect.set(globalThis, "readyToQuit", true);
    });
  });
  if (reason === "normal") await page.evaluate(() => window.olivercode.shell.quit({}));
  else {
    const delayed = await desktop.evaluate(({ BrowserWindow, powerMonitor, dialog }, kind) => {
      let delayed = false;
      const event = {
        preventDefault() {
          delayed = true;
        },
      };
      dialog.showMessageBox = async () => {
        Reflect.set(globalThis, "unexpectedPrompt", true);
        return { response: 0, checkboxChecked: false };
      };
      if (kind === "power") powerMonitor.emit("shutdown", event);
      else BrowserWindow.getAllWindows()[0]?.emit("query-session-end", event);
      return delayed;
    }, reason);
    expect(delayed).toBe(true);
  }
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "readyToQuit")))
    .toBe(true);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "unexpectedPrompt"))).toBeUndefined();
  await desktop.close();
  app = undefined;
}

test("真实窗口发任务，等同意，核对文件、撤回与退出重开", async () => {
  const desktop = await launch();
  expect(await desktop.evaluate(({ app }) => app.getPath("userData"))).toBe(data);
  expect(
    await page.evaluate(() => [typeof process, typeof require, "ipcRenderer" in window]),
  ).toEqual(["undefined", "undefined", false]);
  expect(await page.evaluate(async () => (await window.olivercode.shell.info({})).platform)).toBe(
    process.platform,
  );
  expect(await request({ type: "agents" })).toMatchObject({
    agents: [{ status: { agentId: "test" } }],
  });
  await page.evaluate(() => window.olivercode.settings.set({ theme: "dark" }));
  await expect(page.locator(".win")).toHaveAttribute("data-theme", "dark");
  const file = await create();
  const turnId = await approve();
  expect(await readFile(file, "utf8")).toBe("模拟任务已完成。\r\n");
  expect(await request({ type: "undo_preview", taskId: "task", turnId })).toMatchObject({
    files: [{ path: "模拟结果.txt", canUndo: true, modified: false }],
  });
  expect(await request({ type: "undo", commandId: "undo", taskId: "task", turnId })).toMatchObject({
    status: "done",
  });
  expect(await readFile(file, "utf8")).toBe("原文\r\n");
  await quit();
  await checkStopped();
  await launch();
  await expect(page.locator(".win")).toHaveAttribute("data-theme", "dark");
  expect(await request({ type: "conversation", taskId: "task" })).toMatchObject({
    task: { state: "completed" },
    turns: [{ undone: true, canRedo: true }],
  });
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
});

test("拒绝伪造的命令和协议，选择器授权无需二次确认，其他来源必须显示完整路径", async () => {
  const desktop = await launch();
  await writeFile(join(project, "阅读.txt"), "ok");
  await writeFile(join(project, "程序.EXE"), "not-a-program");
  await desktop.evaluate(({ dialog, shell }, path) => {
    const opened: string[] = [];
    Reflect.set(globalThis, "opened", opened);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    shell.openPath = async (file) => {
      opened.push(`open:${file}`);
      return "";
    };
    shell.openExternal = async (url) => {
      opened.push(`url:${url}`);
    };
    shell.showItemInFolder = (file) => {
      opened.push(`show:${file}`);
    };
  }, project);
  const trust = { type: "trust", commandId: "trust", projectDir: project } as const;
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      Reflect.set(globalThis, "trustDetail", options?.detail);
      return { response: 0, checkboxChecked: false };
    };
  });
  await expect(request(trust)).rejects.toThrow(/cancelled/);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "trustDetail"))).toContain(project);
  await expect(
    page.evaluate(
      (dir) =>
        window.olivercode.shell.openFile({ projectDir: dir, path: "阅读.txt", with: "default" }),
      project,
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.shell.openUrl({ url: "file:///test.txt" })),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() =>
      window.olivercode.shell.previewOpen({ previewId: "p", url: "javascript:void(0)" }),
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.settings.set({ gitPath: "invalid" })),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() =>
      window.olivercode.setup.addCustom({ name: "unavailable", command: "invalid" }),
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.terminal.input({ terminalId: "foo", data: "invalid" })),
  ).rejects.toThrow();
  expect(await page.evaluate(() => window.olivercode.shell.pickFolder({}))).toEqual({
    path: project,
  });
  expect(await request(trust)).toMatchObject({ status: "done" });
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const imported = join(project, "导入");
  await mkdir(imported);
  expect(await request({ ...trust, projectDir: imported, commandId: "imported" })).toMatchObject({
    status: "done",
  });
  expect(await request({ type: "project", projectDir: imported })).toMatchObject({ trusted: true });
  for (const path of [join(data, "settings.json"), "../outside.txt"]) {
    await expect(
      request({
        type: "create",
        projectDir: project,
        agentId: "test",
        text: "附件",
        taskId: "blocked",
        commandId: "unselected",
        attachments: [{ type: "file", path }],
      }),
    ).rejects.toThrow(/file_not_selected|access_denied/);
  }
  expect(await request({ type: "tasks" })).toMatchObject({ tasks: [] });
  await expect(
    page.evaluate(() => window.olivercode.shell.pickSave({ name: "../foo", extension: "txt" })),
  ).rejects.toThrow();
  await page.evaluate(async (dir) => {
    const { shell } = window.olivercode;
    await shell.openFile({ projectDir: dir, path: "阅读.txt", with: "default" });
    await shell.openFile({ projectDir: dir, path: "程序.EXE", with: "default" });
    await shell.openUrl({ url: "https://example.test/" });
  }, project);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "opened"))).toEqual([
    `open:${join(project, "阅读.txt")}`,
    `show:${join(project, "程序.EXE")}`,
    "url:https://example.test/",
  ]);
  const dest = join(project, "导出.txt");
  await desktop.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, dest);
  expect(await page.evaluate(() => window.olivercode.shell.exportLogs({}))).toEqual({ path: dest });
  const lines = await readFile(dest, "utf8");
  expect(lines).toContain("ipc_rejected engine.request cancelled");
  expect(lines).toContain("ipc_rejected shell.openUrl access_denied");
  expect(lines).not.toContain(project);
  expect(lines).not.toContain("阅读.txt");
  await desktop.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.once("will-frame-navigate", (event) => {
      Reflect.set(globalThis, "navigationBlocked", event.defaultPrevented);
    });
  });
  await page.evaluate(() => {
    window.open("https://example.test/");
    location.href = "https://example.test/";
  });
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "navigationBlocked")))
    .toBe(true);
  expect(
    await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getURL(),
    ),
  ).toBe("olivercode://app/index.html");
  expect(await page.evaluate(() => location.href)).toBe("olivercode://app/index.html");
  expect(desktop.windows()).toHaveLength(1);
});

test("网页在独立会话中，没有桌面能力，弹窗遮挡时不可见", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/file") {
      res.writeHead(200, { "Content-Disposition": "attachment; filename=sample.txt" });
      res.end("sample");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html;charset=utf-8" });
    res.end(`<title>预览</title><h1>本地预览</h1><a download href="/file">下载</a>
      <img id="pixel" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
      <script>
        const socket = new WebSocket("ws://" + location.host + "/socket");
        socket.onmessage = e => document.body.dataset.socket = e.data;
        const script = document.createElement("script");
        script.src = URL.createObjectURL(new Blob(["document.body.dataset.blob = 'ok'"], {type:"text/javascript"}));
        document.body.append(script);
      </script>`);
  });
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
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing_address");
    const url = `http://127.0.0.1:${address.port}/`;
    const desktop = await launch();
    const visible = () =>
      desktop.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.contentView.children.at(-1)?.getVisible(),
      );
    await desktop.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => {
        Reflect.set(globalThis, "downloadAsked", true);
        return 0;
      };
    });
    await page.evaluate(async (url) => {
      const { shell } = window.olivercode;
      await shell.previewOpen({ previewId: "web", url });
      await shell.previewBounds({
        previewId: "web",
        bounds: { x: 660, y: 100, width: 380, height: 450 },
        visible: true,
        zoom: 1,
      });
    }, url);
    await expect.poll(visible).toBe(true);
    await expect
      .poll(() =>
        desktop.evaluate(({ webContents }) =>
          webContents.getAllWebContents().some((wc) => wc.getTitle() === "预览" && !wc.isLoading()),
        ),
      )
      .toBe(true);
    const detail = await desktop.evaluate(async ({ webContents, session }, url) => {
      const wc = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
      if (!wc) throw new Error("no_preview");
      return {
        separate: wc.session !== session.defaultSession,
        page: await wc.executeJavaScript(`(async () => [
          typeof window.olivercode,typeof require,typeof process,
          (await navigator.permissions.query({name:"geolocation"})).state,
          window.open("about:blank") === null
        ])()`),
      };
    }, url);
    expect(detail).toEqual({
      separate: true,
      page: ["undefined", "undefined", "undefined", "denied", true],
    });
    await expect
      .poll(() =>
        desktop.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((wc) => wc.getURL() === url)
              ?.executeJavaScript(
                '[document.body.dataset.socket,document.body.dataset.blob,document.getElementById("pixel").naturalWidth]',
              ),
          url,
        ),
      )
      .toEqual(["ok", "ok", 1]);
    await page.evaluate(() => {
      const layer = document.createElement("div");
      layer.className = "ly";
      layer.innerHTML = '<div role="status" class="toast">完成</div>';
      document.body.append(layer);
    });
    await page.evaluate(() => window.olivercode.shell.info({}));
    expect(await visible()).toBe(true);
    const shot = await page.evaluate(() =>
      window.olivercode.shell.previewShot({ previewId: "web" }),
    );
    expect(Buffer.from(shot.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    await page.evaluate(() => {
      const sheet = document.createElement("div");
      sheet.setAttribute("role", "dialog");
      sheet.id = "test-sheet";
      document.body.append(sheet);
    });
    await expect.poll(visible).toBe(false);
    await expect(
      page.evaluate(() => window.olivercode.shell.previewShot({ previewId: "web" })),
    ).rejects.toThrow(/preview_hidden/);
    await page.evaluate(() => document.getElementById("test-sheet")?.remove());
    await expect.poll(visible).toBe(true);
    await desktop.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((wc) => wc.getURL() === url)
          ?.executeJavaScript('document.querySelector("a").click()'),
      url,
    );
    await expect
      .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "downloadAsked")))
      .toBe(true);
    await page.evaluate(async () => {
      const { shell } = window.olivercode;
      await shell.previewAct({ previewId: "web", action: "reload" });
      await shell.previewClose({ previewId: "web" });
    });
    await expect
      .poll(() =>
        desktop.evaluate(
          ({ webContents }, url) =>
            webContents.getAllWebContents().some((wc) => wc.getURL() === url),
          url,
        ),
      )
      .toBe(false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

async function closeWindow(desktop: ElectronApplication) {
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect
    .poll(() =>
      desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(false);
}

async function reopenWindow(desktop: ElectronApplication) {
  await desktop.evaluate(({ app }) => {
    app.emit("activate");
  });
  await expect
    .poll(() =>
      desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(true);
}

test("关窗留托盘不打断任务，隐藏时退出可取消，重开显示最新状态", async () => {
  const desktop = await launch("engine");
  await desktop.evaluate(({ powerSaveBlocker }) => {
    const original = powerSaveBlocker.start.bind(powerSaveBlocker);
    powerSaveBlocker.start = (type) => {
      const id = original(type);
      Reflect.set(globalThis, "blockerId", id);
      return id;
    };
  });
  const file = await create();
  const blocker = await desktop.evaluate(({ powerSaveBlocker }) => {
    const id = Reflect.get(globalThis, "blockerId");
    return [id, powerSaveBlocker.isStarted(id)];
  });
  expect(blocker).toEqual([expect.any(Number), false]);
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      Reflect.set(globalThis, "asked", true);
      return { response: 0, checkboxChecked: false };
    };
  });
  await closeWindow(desktop);
  expect((await task())?.state).toBe("awaiting_approval");
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "asked"))).toBeUndefined();
  await desktop.evaluate(({ app }) => app.quit());
  await expect.poll(() => desktop.evaluate(() => Reflect.get(globalThis, "asked"))).toBe(true);
  await approve();
  await reopenWindow(desktop);
  expect((await task())?.state).toBe("completed");
  expect(await readFile(file, "utf8")).toBe("模拟任务已完成。\r\n");
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "starts"))).toBe(1);
  const blockerAfter = await desktop.evaluate(() => Reflect.get(globalThis, "blockerId"));
  expect(blockerAfter).not.toBe(blocker[0]);
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
});

test("关闭托盘后关窗由界面确认，可取消、等候和确认，无第二次系统确认", async () => {
  const desktop = await launch();
  await create();
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      Reflect.set(globalThis, "unexpectedPrompt", true);
      return { response: 1, checkboxChecked: false };
    };
  });
  await page.evaluate(async () => {
    await window.olivercode.settings.set({ keepInTray: false });
    window.olivercode.shell.subscribe((event) => {
      if (event.type !== "quit_requested") return;
      const sheet = document.createElement("section");
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-label", "退出 OliverCode？");
      document.body.append(sheet);
    });
  });
  const close = () =>
    desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await close();
  const sheet = page.getByRole("dialog", { name: "退出 OliverCode？" });
  await expect(sheet).toHaveCount(1);
  await page.waitForTimeout(1200);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "unexpectedPrompt"))).toBeUndefined();
  await sheet.evaluate((element) => element.remove());
  expect((await task())?.state).toBe("awaiting_approval");
  await close();
  await expect(sheet).toHaveCount(1);
  await quit();
  await checkStopped();
});

test("只结束本次启动的引擎，重启后不重跑也不重复发问", async () => {
  const desktop = await launch("engine");
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      Reflect.set(globalThis, "message", options?.message);
      return { response: 1, checkboxChecked: false };
    };
  });
  const file = await create();
  await page.evaluate(() =>
    window.olivercode.engine.subscribe((event) => {
      if (event.type === "task") document.body.dataset.taskState = event.task.state;
    }),
  );
  expect(
    await desktop.evaluate(() =>
      (Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess).kill(),
    ),
  ).toBe(true);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "message")))
    .toBe("任务引擎已重新启动");
  await expect(page.locator("body")).toHaveAttribute("data-task-state", "interrupted");
  expect((await task())?.state).toBe("interrupted");
  expect(await readFile(file, "utf8")).toBe("原文\r\n");
  await checkStopped();
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  const current = await request({ type: "conversation", taskId: "task" });
  if (current.type !== "conversation") throw new Error("wrong_response");
  expect(
    current.entries.filter((e) => e.kind === "approval").map((e) => e.approval.status),
  ).toEqual(["cancelled"]);
});

test("同一开发资料只打开一次，第二次启动唤回原窗口", async () => {
  const desktop = await launch();
  await closeWindow(desktop);
  const child = spawn(desktop.process().spawnfile, [dir], {
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    const [code] = await once(child, "exit");
    expect(code).toBe(0);
    await expect
      .poll(() =>
        desktop.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter((win) => win.isVisible()).length,
        ),
      )
      .toBe(1);
    expect(await request({ type: "tasks" })).toMatchObject({ tasks: [] });
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
});

for (const reason of ["normal", "power", "session"] as const) {
  test(`退出或模拟系统关机时，保存未完成的任务并关闭转接器 ${reason}`, async () => {
    await launch();
    const file = await create();
    await quit(reason);
    await checkStopped();
    await launch();
    expect((await task())?.state).toBe("interrupted");
    expect(await readFile(file, "utf8")).toBe("原文\r\n");
    expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  });
}

test("拖入磁盘文件后登记授权，拒绝文本路径和页面构造的 File", async () => {
  await launch();
  const file = join(project, "附件.txt");
  await writeFile(file, "附件");
  const inspect = () =>
    page.evaluate((source) => window.olivercode.tools.inspect({ source }), file);
  await expect(inspect()).rejects.toThrow(/file_not_selected/);
  await expect(
    page.evaluate(
      (path) => window.olivercode.shell.pathForFile?.({ path } as unknown as File),
      file,
    ),
  ).rejects.toThrow(/invalid_file/);
  await expect(
    page.evaluate(() => window.olivercode.shell.pathForFile?.(new File(["fake"], "附件.txt"))),
  ).rejects.toThrow(/invalid_file/);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "dropped";
    document.body.append(input);
  });
  await page.locator("#dropped").setInputFiles(file);
  const result = await page.evaluate(async () => {
    const source = document.querySelector<HTMLInputElement>("#dropped")?.files?.[0];
    if (!source) throw new Error("missing_file");
    const data = new DataTransfer();
    data.items.add(source);
    const drop = new DragEvent("drop", { dataTransfer: data });
    const actual = drop.dataTransfer?.files[0];
    if (!actual) throw new Error("missing_drop");
    return window.olivercode.shell.pathForFile?.(actual);
  });
  expect(result).toBe(file);
  // Authorization reached the temporary tools service.
  await expect(inspect()).rejects.toThrow(/not_implemented/);
});

test("连续崩溃只自动重启三次，等一次人工重试", async () => {
  const desktop = await launch("engine");
  await desktop.evaluate(({ dialog }) => {
    const messages: string[] = [];
    Reflect.set(globalThis, "messages", messages);
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      if (options?.type === "error") {
        messages.push(options.message);
        await new Promise<void>((resolve) => Reflect.set(globalThis, "retry", resolve));
      }
      return { response: 1, checkboxChecked: false };
    };
  });
  const starts = () => desktop.evaluate(() => Reflect.get(globalThis, "starts"));
  for (let i = 1; i <= 4; i++) {
    await expect.poll(starts).toBe(i);
    await expect
      .poll(async () =>
        request({ type: "tasks" }).then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    expect(
      await desktop.evaluate(() =>
        (Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess).kill(),
      ),
    ).toBe(true);
  }
  const messages = () => desktop.evaluate(() => Reflect.get(globalThis, "messages"));
  await expect.poll(messages).toEqual(["任务引擎在一分钟内多次停止，已暂停自动重启"]);
  expect(await starts()).toBe(4);
  await expect(request({ type: "tasks" })).rejects.toThrow(/access_denied|engine_unavailable/);
  await desktop.evaluate(() => Reflect.get(globalThis, "retry")());
  await expect.poll(starts).toBe(5);
  await expect
    .poll(async () =>
      request({ type: "tasks" }).then(
        () => true,
        () => false,
      ),
    )
    .toBe(true);
  expect(await messages()).toHaveLength(1);
});

test("主界面允许同源模块 Worker 和 xterm 动态样式，仍禁止内联脚本", async () => {
  await launch("ui");
  expect(
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker("/assets/probe.js", { type: "module" });
          worker.onmessage = (event) => {
            worker.terminate();
            resolve(event.data);
          };
          worker.onerror = (event) => reject(new Error(event.message || "worker_failed"));
          worker.postMessage(41);
        }),
    ),
  ).toEqual([42, "undefined"]);
  await page.addStyleTag({ url: "/assets/xterm.css" });
  const result = await page.evaluate(async (url) => {
    const { Terminal } = await import(url);
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;top:100px;left:0;width:500px;height:120px";
    document.body.append(container);
    const terminal = new Terminal({ rows: 2, cols: 32 });
    terminal.open(container);
    await new Promise<void>((done) => terminal.write("OliverCode", done));
    const styles = [...container.querySelectorAll("style")].map(
      (s) => s.sheet?.cssRules.length ?? 0,
    );
    return { styles };
  }, "/assets/xterm.js");
  expect(result.styles.some((n) => n > 0)).toBe(true);
  await expect(page.locator(".xterm-rows")).toContainText("OliverCode");
  expect(
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          document.addEventListener(
            "securitypolicyviolation",
            (event) => resolve(event.effectiveDirective),
            { once: true },
          );
          const inline = document.createElement("script");
          inline.textContent = "document.body.dataset.injected = 'yes'";
          document.head.append(inline);
        }),
    ),
  ).toBe("script-src-elem");
  expect(await page.locator("body").getAttribute("data-injected")).toBeNull();
});

test("每秒 200 次页面更新时记录浮层观察开销", async () => {
  await launch("ui");
  const result = await page.evaluate(async () => {
    const container = document.createElement("section");
    for (let i = 0; i < 5000; i++) container.append(document.createElement("span"));
    document.body.append(container);
    const line = document.createElement("div");
    container.append(line);
    await Promise.resolve();
    function sample(): { calls: number; elapsed: number } {
      return JSON.parse(document.documentElement.dataset.observer ?? "{}");
    }
    const before = sample(),
      start = performance.now();
    for (let i = 1; i <= 200; i++) {
      await new Promise((done) => setTimeout(done, Math.max(0, start + i * 5 - performance.now())));
      line.textContent = String(i);
    }
    await Promise.resolve();
    const after = sample();
    return {
      wallMs: performance.now() - start,
      calls: after.calls - before.calls,
      observerMs: after.elapsed - before.elapsed,
    };
  });
  console.log("MutationObserver", result);
  expect(result.calls).toBeGreaterThanOrEqual(200);
  expect(result.observerMs).toBeLessThan(result.wallMs * 0.05);
});

test("软件内提醒通过 shell.notice 交给界面，preload 不创建提示", async () => {
  const desktop = await launch();
  await create();
  // Focus is owned by the host OS. Exercise the focused branch even on headless CI.
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.isFocused = () => true;
  });
  const event = await page.evaluate(async () => {
    const { shell, settings } = window.olivercode;
    await settings.set({ notify: { system: false, inApp: true } });
    const result = new Promise((resolve) => {
      const off = shell.subscribe((event) => {
        if (event.type === "notice") {
          off();
          resolve(event);
        }
      });
    });
    await shell.notify({ taskId: "task", title: "请查看", body: "要删除文件" });
    return result;
  });
  expect(event).toEqual({ type: "notice", taskId: "task", title: "请查看", body: "要删除文件" });
  await expect(page.locator(".ly .toast")).toHaveCount(0);
});
