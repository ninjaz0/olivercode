import { join, resolve } from "node:path";
import { AppSettings, EngineEvent, SettingsApi, type ShellApi } from "@olivercode/contracts";
import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  powerMonitor,
  screen,
  type WebContents,
} from "electron";
import type { z } from "zod";
import { attachBridge } from "./bridge.ts";
import { appDirectory, devDirectory, runtime } from "./config.ts";
import { Host } from "./host.ts";
import { declareScheme, home, isolated, lockContents, serveUI } from "./pages.ts";
import { createPreview } from "./preview.ts";
import { createQuitFlow } from "./quit.ts";
import { createRecovery } from "./recovery.ts";
import { atomic, LocalLog, readJson } from "./storage.ts";
import { createSystem } from "./system.ts";
import { text } from "./text.ts";
import { fitWindow, minimum, placement, QuitKeys } from "./window-state.ts";
import { channel, type Push, parseEvent } from "./wire.ts";

type ShellEvent = z.infer<typeof ShellApi.events>;
const mac = process.platform === "darwin";
app.setName(text.app);
const dataDir = app.isPackaged
  ? appDirectory(() => app.getPath("appData"))
  : devDirectory(__dirname);
app.setPath("userData", dataDir);
app.setPath("sessionData", dataDir);
app.setPath("crashDumps", dataDir);
app.setAppLogsPath(join(dataDir, "logs"));
app.commandLine.appendSwitch("use-mock-keychain");
app.commandLine.appendSwitch("password-store", "basic");
app.enableSandbox();
declareScheme();
const log = new LocalLog(dataDir);
const mainWindow = Promise.withResolvers<() => void>();

function overlay(dark: boolean) {
  return {
    color: dark ? "#0e0f11" : "#e6e8ed",
    symbolColor: dark ? "#f1f2f5" : "#17181c",
    height: 34,
  };
}

async function start() {
  void log.write("start");
  if (process.platform === "win32")
    app.setAppUserModelId(app.isPackaged ? "OliverCode" : "OliverCode.Dev");
  await serveUI(resolve(__dirname, "ui"));
  const path = join(dataDir, "window.json");
  const saved = await readJson(path, placement.nullable(), null);
  const display = saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    ...fitWindow(saved, display.workArea),
    minWidth: minimum.width,
    minHeight: minimum.height,
    title: text.app,
    titleBarStyle: "hidden",
    show: false,
    autoHideMenuBar: true,
    ...(mac
      ? { trafficLightPosition: { x: 12, y: 17 } }
      : { titleBarOverlay: overlay(nativeTheme.shouldUseDarkColors) }),
    webPreferences: { ...isolated, preload: join(__dirname, "preload.cjs") },
  });
  if (saved?.maximized) win.maximize();
  lockContents(win.webContents, () => false);
  const config = runtime(dataDir, __dirname, app.isPackaged);
  let settings = AppSettings.parse({});
  let accepting = false;
  let shuttingDown = false;
  let finished = false;
  let closing = false;
  const keys = new QuitKeys();

  function publish(push: Push) {
    if (!win.isDestroyed() && win.webContents.getURL() === home)
      win.webContents.send(channel.event, parseEvent(push));
  }
  const shell = (event: ShellEvent) => publish({ service: "shell", event });
  function windowEvent() {
    if (!win.isDestroyed())
      shell({ type: "window", focused: win.isFocused(), visible: win.isVisible() });
  }
  function applyTheme() {
    const dark = nativeTheme.shouldUseDarkColors;
    if (!mac)
      win.setTitleBarOverlay(
        overlay(settings.theme === "system" ? dark : settings.theme === "dark"),
      );
    shell({ type: "system_theme", dark });
  }
  function attachKeys(contents: WebContents) {
    contents.on("before-input-event", (event, input) => {
      if (keys.handle(input, settings.quitShortcut, quitFlow.request)) event.preventDefault();
    });
    contents.on("blur", () => keys.reset());
  }
  function prompt(options: Electron.MessageBoxOptions) {
    return win.isVisible() && !win.isMinimized()
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options);
  }
  let dirty = false;
  let quitSheet = false;
  const quitFlow = createQuitFlow({
    canAskUI() {
      if (win.webContents.isCrashed() || !accepting) return false;
      if (dirty && (!win.isVisible() || win.isMinimized())) show();
      return win.isVisible() && !win.isMinimized();
    },
    askUI: () => shell({ type: "quit_requested" }),
    async askSystem() {
      if (dirty) return false;
      const count = system.count();
      if (!count) return true;
      const { response } = await prompt({
        type: "warning",
        message: text.quitQuestion,
        detail: text.unfinished(count),
        buttons: [text.cancel, text.quit],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      return response === 1;
    },
    finish() {
      closing = true;
      accepting = false;
      recovery.close();
      rendererRecovery.close();
      setImmediate(() => void finish());
    },
  });
  attachKeys(win.webContents);
  const preview = createPreview(win, (state) => shell({ type: "preview", state }), attachKeys);
  const system = createSystem(win, () => settings, {
    open: (route) => {
      void show(route);
    },
    quit: quitFlow.request,
    notice(title, body, taskId) {
      shell({ type: "notice", title, body, taskId });
    },
  });
  const host = new Host(config, {
    ready(snapshot) {
      settings = snapshot.settings;
      system.load(snapshot.tasks);
      applyTheme();
      void log.write("engine_ready");
    },
    push(push) {
      if (push.service === "settings") {
        settings = SettingsApi.events.parse(push.event).settings;
        system.refresh();
        applyTheme();
      } else if (push.service === "engine") system.update(EngineEvent.parse(push.event));
      publish(push);
    },
    reset() {
      win.webContents.reload();
    },
    exit(code) {
      void log.engineExit(code);
    },
    crashed() {
      accepting = false;
      system.pause();
      recovery.crashed();
    },
  });
  const recovery = createRecovery({
    start: () => host.start(),
    recovered() {
      accepting = true;
      void log.write("engine_recovered");
    },
    async notify(signal) {
      await prompt({ type: "warning", message: text.recovered, detail: text.recoveryNote, signal });
    },
    async retry(limited) {
      void log.write("engine_failed");
      const { response } = await prompt({
        type: "error",
        message: limited ? text.crashLimit : text.startup,
        detail: text.startupNote,
        buttons: [text.quit, text.retry],
        defaultId: 1,
        cancelId: 0,
      });
      return response === 1;
    },
    quit: quitFlow.shutdown,
  });
  const rendererRecovery = createRecovery({
    start: () => win.loadURL(home),
    recovered() {
      windowEvent();
    },
    async notify() {},
    async retry(limited) {
      const { response } = await prompt({
        type: "error",
        message: limited ? text.rendererLimit : text.rendererFailed,
        buttons: [text.quit, text.retry],
        defaultId: 1,
        cancelId: 0,
      });
      return response === 1;
    },
    quit: quitFlow.request,
  });
  function show(route?: ShellEvent) {
    if (closing || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (route) shell(route);
  }

  let savedPosition = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    clearTimeout(timer);
    if (win.isDestroyed()) return savedPosition;
    const bounds = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    savedPosition = savedPosition
      .then(() => atomic(path, JSON.stringify(bounds)))
      .catch(() => {
        void log.write("window_failed");
      });
    return savedPosition;
  }
  function moved() {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), 250);
  }
  function reposition() {
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    const bounds = win.getNormalBounds();
    win.setBounds(
      fitWindow({ ...bounds, maximized: false }, screen.getDisplayMatching(bounds).workArea),
    );
  }

  async function finish() {
    keys.reset();
    preview.close();
    try {
      await Promise.all([save(), host.close()]);
    } catch {
      await log.write("shutdown_failed");
      if (!shuttingDown)
        await dialog.showMessageBox(win, { type: "error", message: text.saveError });
    }
    system.close();
    await log.write("stop");
    finished = true;
    app.quit();
  }
  function shutdown() {
    shuttingDown = true;
    quitFlow.shutdown();
  }
  app.on("before-quit", (event) => {
    if (finished) return;
    event.preventDefault();
    quitFlow.request();
  });
  win.on("close", (event) => {
    if (finished) return;
    event.preventDefault();
    if (closing || quitSheet) return;
    if (!settings.keepInTray) return quitFlow.request();
    void save();
    win.hide();
  });
  win.on("query-session-end", (event) => {
    event.preventDefault();
    shutdown();
  });
  win.on("session-end", shutdown);
  powerMonitor.on("shutdown", (...args: unknown[]) => {
    (args[0] as { preventDefault?: () => void } | undefined)?.preventDefault?.();
    shutdown();
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  win.on("show", windowEvent);
  win.on("hide", () => {
    windowEvent();
    void quitFlow.fallback();
  });
  win.on("minimize", () => {
    if (!quitSheet) void quitFlow.fallback();
  });
  win.on("unresponsive", () => void quitFlow.fallback());
  win.on("focus", windowEvent);
  win.on("blur", windowEvent);
  win.on("resize", moved);
  win.on("move", moved);
  screen.on("display-removed", reposition);
  screen.on("display-metrics-changed", reposition);
  nativeTheme.on("updated", applyTheme);
  win.webContents.on("page-title-updated", (event) => event.preventDefault());
  win.webContents.on("will-prevent-unload", (event) => {
    if (closing) event.preventDefault();
  });
  win.webContents.on("render-process-gone", () => {
    dirty = false;
    quitSheet = false;
    void log.write("renderer_failed");
    preview.close();
    void quitFlow.fallback();
    if (!closing) rendererRecovery.crashed();
  });
  win.webContents.on("did-finish-load", () => {
    void win.webContents.insertCSS(
      ".hd{app-region:drag}.hd :is(button,input,select,textarea,a,[role=button]){app-region:no-drag}",
    );
    windowEvent();
  });
  attachBridge({
    win,
    host,
    system,
    preview,
    log,
    dataDir,
    settings: () => settings,
    quit: quitFlow.fromUI,
    quitSheet(visible, editing) {
      dirty = editing;
      quitSheet = visible;
      quitFlow.sheet(visible);
    },
    accepting: () => accepting,
  });
  await host.start();
  if (closing) return;
  accepting = true;
  await win.loadURL(home);
  win.show();
  mainWindow.resolve(show);
  void log.write("window_open");
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  // Electron can deliver a second launch after ready, while start() is still
  // awaiting disk or engine I/O. Never reveal a half-initialized window.
  const activate = () => void mainWindow.promise.then((show) => show());
  app.on("activate", activate);
  app.on("second-instance", () => {
    void log.write("second_instance");
    activate();
  });
  app.on("login", (event, _wc, _details, _auth, callback) => {
    event.preventDefault();
    callback();
  });
  app.on("select-client-certificate", (event, _wc, _url, _certificates, callback) => {
    event.preventDefault();
    callback();
  });
  void app
    .whenReady()
    .then(start)
    .catch(async () => {
      await log.write("engine_failed");
      dialog.showErrorBox(text.startup, text.startupNote);
      app.exit(1);
    });
}
