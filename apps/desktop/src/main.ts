import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRescue, palette, preset } from "@olivercode/appearance";
import {
  AppSettings,
  EngineEvent,
  ForgeApi,
  HealthApi,
  ServiceError,
  SettingsApi,
  type ShellApi,
  safeTitle,
} from "@olivercode/contracts";
import { mailbox } from "@olivercode/health/desktop";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeTheme,
  powerMonitor,
  safeStorage,
  screen,
  type WebContents,
} from "electron";
import type { z } from "zod";
import { background } from "../../host/src/background.ts";
import { allowClient } from "../../host/src/limits.ts";
import { policyLocation, readPolicy } from "../../host/src/policy.ts";
import { flag } from "../../host/src/service.ts";
import { prepareAppearance, windowColors } from "./appearance.ts";
import { attachBridge } from "./bridge.ts";
import { appDirectory, devDirectory, runtime } from "./config.ts";
import { desktopDevices } from "./devices.ts";
import { Host } from "./host.ts";
import { createModeSwitch, readRealAI, rememberMode } from "./modes.ts";
import { networkService } from "./network/index.ts";
import { declareScheme, home, isolated, lockContents, serveUI } from "./pages.ts";
import { selectedFolder } from "./policy.ts";
import { createPreview } from "./preview.ts";
import { promptInbox } from "./prompt-links.ts";
import { createQuitFlow } from "./quit.ts";
import { createRecovery } from "./recovery.ts";
import { atomic, LocalLog, readJson } from "./storage.ts";
import { createSystem } from "./system.ts";
import { folderArgument } from "./terminal-command.ts";
import { text } from "./text.ts";
import { createVault } from "./vault.ts";
import { applyVisualTheme } from "./visual.ts";
import { fitWindow, minimum, placement, QuitKeys } from "./window-state.ts";
import { taskWindows, type Windows } from "./windows/index.ts";
import { channel, type Push, parseEvent } from "./wire.ts";

type ShellEvent = z.infer<typeof ShellApi.events>;
const mac = process.platform === "darwin";
app.setName(text.app);
const dataDir = app.isPackaged
  ? appDirectory(() => app.getPath("appData"))
  : devDirectory(__dirname);
const headless = process.argv.slice(1).includes(flag);
const sessionDir = headless ? join(dataDir, "service-session") : dataDir;
if (headless) mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
app.setPath("userData", sessionDir);
app.setPath("sessionData", sessionDir);
app.setPath("crashDumps", dataDir);
app.setAppLogsPath(join(dataDir, "logs"));
app.commandLine.appendSwitch("use-mock-keychain");
app.commandLine.appendSwitch("password-store", "basic");
app.enableSandbox();
declareScheme();
const log = new LocalLog(dataDir, 90);
const mainWindow = Promise.withResolvers<(route?: ShellEvent) => void>();
const prompts = promptInbox();
let detached: Windows | undefined;
let closing = false;
let finished = false;
let shuttingDown = false;
let flow: ReturnType<typeof createQuitFlow> | undefined;

async function stopped(win?: BrowserWindow) {
  await log.write("stop");
  finished = true;
  if (win && !win.isDestroyed()) {
    // Consent and persistence are complete. app.quit() alone would wait for
    // the page's beforeunload handler, even when that page has stopped running.
    // Suppress Electron's implicit last-window quit in favour of the one below.
    app.once("window-all-closed", () => {});
    win.destroy();
  }
  app.quit();
}

// A quit can precede Electron readiness or the first window. Until ownership
// passes to the window there is no engine to drain and no sheet to show.
function requestExit() {
  if (closing) return;
  if (detached?.size())
    return void detached.drain().then((ok) => {
      if (ok) requestExit();
    });
  if (!flow?.pending()) void log.write("quit_requested");
  if (flow) return shuttingDown ? flow.shutdown() : flow.request();
  closing = true;
  void stopped();
}

function shutdown() {
  shuttingDown = true;
  requestExit();
}

function overlay(dark: boolean) {
  const colors = palette(preset("default", dark ? "dark" : "light"), {}, "default");
  return {
    color: colors.canvas,
    symbolColor: colors.ink,
    height: 34,
  };
}

async function start() {
  if (closing) return;
  powerMonitor.on("shutdown", (...args: unknown[]) => {
    (args[0] as { preventDefault?: () => void } | undefined)?.preventDefault?.();
    shutdown();
  });
  if (process.platform === "win32")
    app.setAppUserModelId(app.isPackaged ? "OliverCode" : "OliverCode.Dev");
  const organization = await readPolicy();
  if (!allowClient(organization.policy, "desktop")) throw new ServiceError("managed_policy");
  const appearance = await prepareAppearance(dataDir);
  let canvas = overlay(nativeTheme.shouldUseDarkColors).color;
  await serveUI(resolve(__dirname, "ui"), () => canvas);
  if (closing) return;
  const path = join(dataDir, "window.json");
  const saved = await readJson(path, placement.nullable(), null);
  if (closing) return;
  const display = saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    ...fitWindow(saved, display.workArea),
    minWidth: minimum.width,
    minHeight: minimum.height,
    title: text.app,
    titleBarStyle: "hidden",
    show: false,
    backgroundColor: canvas,
    autoHideMenuBar: true,
    ...(mac
      ? { trafficLightPosition: { x: 12, y: 17 } }
      : { titleBarOverlay: overlay(nativeTheme.shouldUseDarkColors) }),
    webPreferences: { ...isolated, preload: join(__dirname, "preload.cjs") },
  });
  lockContents(win.webContents, () => false);
  const proxies = win.webContents.session;
  let engine: Host | undefined;
  const network = await networkService(
    dataDir,
    createVault(dataDir, safeStorage),
    (url) => proxies.resolveProxy(url),
    process.env,
    (state) => engine?.setNetwork(state),
  ).catch(() => {
    // A machine that forbids loopback listeners can still start and work offline.
    const unavailable = async (): Promise<never> => {
      throw new Error("network_unavailable");
    };
    return {
      handlers: { getProxy: unavailable, setProxy: unavailable, testProxy: unavailable },
      defaults: () => undefined,
      close: async () => {},
    };
  });
  if (closing) {
    await network.close();
    return;
  }
  const config = (confirmed: boolean): import("./config.ts").Runtime => ({
    ...runtime(dataDir, __dirname, app.isPackaged, confirmed),
    network: network.defaults(),
    organization,
  });
  let settings = AppSettings.parse({});
  let accepting = false;
  let replacing = false;
  let opened = false;
  const keys = new QuitKeys();

  const children: Windows = taskWindows({
    win,
    active: () => accepting && !closing && !replacing,
    host: () => host,
    show: () => show(),
    keys: attachKeys,
  });
  detached = children;
  function publish(push: Push) {
    if (!replacing && children.push(push)) return;
    // Crash recovery replays events into the same document. Mode changes must
    // keep the new database's events away from the previous document.
    if (!replacing && !win.isDestroyed() && win.webContents.getURL() === home)
      win.webContents.send(channel.event, parseEvent(push));
  }
  const shell = (event: ShellEvent) => publish({ service: "shell", event });
  function windowEvent() {
    if (!win.isDestroyed())
      shell({ type: "window", focused: win.isFocused(), visible: win.isVisible() });
  }
  let generation = 0;
  async function applyTheme() {
    const revision = ++generation;
    const dark = nativeTheme.shouldUseDarkColors;
    const colors = await windowColors(settings, dark, (id) =>
      host.call({ service: "appearance", method: "get", input: { id } }),
    );
    if (win.isDestroyed() || revision !== generation) return;
    canvas = colors.canvas;
    win.setBackgroundColor(canvas);
    if (!mac) win.setTitleBarOverlay({ color: canvas, symbolColor: colors.ink, height: 34 });
    applyVisualTheme(win, settings.theme === "system" ? dark : settings.theme === "dark");
    shell({ type: "system_theme", dark });
  }
  let rescuing = false;
  async function disableStyle(startup = false) {
    if (rescuing || closing || (!startup && !settings.cssEnabled)) return;
    rescuing = true;
    const selected = () =>
      settings.appearance?.styleMode === "advanced"
        ? settings.appearance.advancedCss
        : settings.appearance?.css;
    const original = selected();
    const set = (cssEnabled: boolean) =>
      host.call({ service: "settings", method: "set", input: { cssEnabled } });
    let undo = false;
    try {
      if (!startup) await set(false);
      await appearance.healthy();
      if (closing || !original) return;
      // The renderer may be unusable. Keep both the action and undo native.
      const result = await prompt({
        type: "info",
        message: text.rescued,
        detail: text.rescueHelp,
        buttons: [text.rescueKeep, text.rescueUndo],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (result.response === 1 && !closing && selected() === original) {
        undo = true;
        await set(true);
      }
    } catch {
      if (!closing)
        await prompt({ type: "error", message: undo ? text.rescueUndoFailed : text.rescueFailed });
    } finally {
      rescuing = false;
    }
  }
  function rescue() {
    void disableStyle();
  }
  function attachKeys(contents: WebContents) {
    contents.on("before-input-event", (event, input) => {
      if (input.isComposing) {
        keys.reset();
        return;
      }
      if (isRescue(input)) {
        event.preventDefault();
        rescue();
        return;
      }
      if (bridge.modal()) {
        keys.reset();
        return;
      }
      if (keys.handle(input, settings.quitShortcut, requestExit)) event.preventDefault();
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
  let unresponsive = false;
  const quitFlow = createQuitFlow({
    needsConfirmation: () => dirty || (!host.attached && system.count() > 0),
    canAskUI() {
      if (unresponsive || win.webContents.isCrashed() || !accepting) return false;
      if (dirty && (!win.isVisible() || win.isMinimized())) show();
      return win.isVisible() && !win.isMinimized();
    },
    probe(id) {
      if (quitSheet && (!win.isVisible() || win.isMinimized())) show();
      win.webContents.send(channel.quit, id);
    },
    askUI: () => shell({ type: "quit_requested" }),
    async askSystem() {
      const draft = dirty;
      const count = host.attached ? 0 : system.count();
      if (!draft && !count) return true;
      const { response } = await prompt({
        type: "warning",
        message: draft ? text.draftQuestion : text.quitQuestion,
        detail: [draft && text.draftLoss, count && text.unfinished(count)]
          .filter(Boolean)
          .join("\n\n"),
        buttons: draft ? [text.continueEditing, text.discardAndQuit] : [text.cancel, text.quit],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      if (draft && response !== 1 && !closing) show();
      return response === 1;
    },
    finish() {
      closing = true;
      accepting = false;
      recovery.close();
      rendererRecovery.close();
      const switching = modes.close();
      setImmediate(() => void finish(switching));
    },
  });
  attachKeys(win.webContents);
  const devices = desktopDevices({
    settings: () => settings.devices,
    notify: (taskId) => shell({ type: "device", taskId }),
    async confirm(info, signal, app) {
      if (!accepting || locked || !win.isVisible() || win.isMinimized()) return "cancel";
      const { response } = await prompt({
        type: "question",
        signal,
        noLink: true,
        defaultId: 0,
        cancelId: 0,
        message: app ? `允许 AI 操作真机「${info.name}」？` : `连接安卓真机「${info.name}」？`,
        detail: app
          ? `仅限这次连接的当前任务和前台应用 ${app}。AI 可看截图、读屏标签和报错并操作应用，画面可能包含私人通知。切换应用或接手将停止控制。`
          : "手机画面可能包含私人通知。允许电脑操作后可点按和输入，AI 仍需单独允许。",
        buttons: app ? ["取消", "允许本次连接"] : ["取消", "只看画面", "允许我操作"],
      });
      if (signal.aborted || !accepting || locked || !win.isVisible() || response === 0)
        return "cancel";
      return response === 1 && !app ? "view" : "allow";
    },
  });
  const preview = createPreview(
    win,
    (state) => shell({ type: "preview", state }),
    attachKeys,
    dataDir,
    (taskId) => shell({ type: "browser", taskId }),
  );
  const system = createSystem(win, () => settings, {
    watching: children.watching,
    open: (route) => {
      if (route?.taskId && children.focus(route.taskId)) return;
      void show(route);
    },
    quit: requestExit,
    rescue,
    sound(event) {
      shell({ type: "sound", event, at: Date.now() });
    },
    notice(title, body, taskId) {
      shell({ type: "notice", title, body, taskId });
    },
  });
  const host = new Host(config(false), {
    browser: {
      ...preview.browser,
      device: devices.call,
      revoke(taskId, turnId) {
        preview.browser.revoke(taskId, turnId);
        devices.revoke(taskId, turnId);
      },
    },
    ready(snapshot) {
      preview.ready(host.realAI, snapshot.tasks);
      devices.ready(snapshot.tasks);
      preview.settings(snapshot.settings);
      settings = snapshot.settings;
      applyLocal();
      reportPower();
      children.load(snapshot.tasks);
      system.load(snapshot.tasks);
      applyTheme();
      void log.write("engine_ready");
    },
    push(push) {
      if (push.service === "settings") {
        settings = SettingsApi.events.parse(push.event).settings;
        preview.settings(settings);
        if (!settings.devices.enabled) devices.reset();
        else if (!settings.devices.agent) devices.revoke();
        applyLocal();
        if (!settings.titleStatus && !win.isDestroyed()) win.setTitle(text.app);
        system.refresh();
        applyTheme();
      } else if (push.service === "health") {
        if (HealthApi.events.parse(push.event).state.reading?.warnings.includes("memory"))
          preview.pressure();
      } else if (push.service === "forge") {
        const event = ForgeApi.events.parse(push.event);
        if (event.type === "notice") system.pull(event.taskId, event.number, event.reason);
      } else if (push.service === "engine") {
        const event = EngineEvent.parse(push.event);
        if (event.type === "task_deleted") {
          bridge.voice.deleted(event.taskId);
          preview.deleted(event.taskId);
          devices.deleted(event.taskId);
        }
        if (event.type === "task") {
          preview.task(event.task);
          devices.task(event.task);
        }
        system.update(event);
      }
      publish(push);
    },
    reset() {
      win.webContents.reload();
    },
    exit(code) {
      void log.engineExit(code);
    },
    crashed() {
      preview.take();
      devices.reset();
      accepting = false;
      system.pause();
      recovery.crashed();
    },
  });
  engine = host;
  let locked = powerMonitor.getSystemIdleState(60) === "locked";
  function reportPower() {
    host.power({ locked, battery: powerMonitor.isOnBatteryPower() });
  }
  powerMonitor.on("lock-screen", () => {
    locked = true;
    preview.lock(true);
    devices.reset();
    reportPower();
  });
  powerMonitor.on("unlock-screen", () => {
    locked = false;
    preview.lock(false);
    reportPower();
  });
  powerMonitor.on("on-ac", reportPower);
  powerMonitor.on("on-battery", reportPower);
  powerMonitor.on("resume", reportPower);
  const nativeSession = win.webContents.session;
  const windows = process.platform === "win32";
  function applyLocal() {
    bridge.voice.refresh();
    log.retain(settings.health.logDays);
    const on = (mac || windows) && (settings.health.spellcheck ?? mac);
    if (nativeSession.isSpellCheckerEnabled() === on) return;
    nativeSession.setSpellCheckerEnabled(on);
    if (windows && on) nativeSession.setSpellCheckerLanguages(["en-US"]);
  }
  nativeSession.on("spellcheck-dictionary-download-failure", () => {
    if (!windows || !nativeSession.isSpellCheckerEnabled()) return;
    nativeSession.setSpellCheckerEnabled(false);
    void host
      .call({
        service: "settings",
        method: "set",
        input: { health: { ...settings.health, spellcheck: false } },
      })
      .catch(() => {});
    shell({ type: "spelling_unavailable" });
  });
  const recovery = createRecovery({
    start: () => host.start(),
    recovered() {
      if (!replacing) accepting = true;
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
    quit: requestExit,
  });
  function show(route?: ShellEvent) {
    if (closing || win.isDestroyed()) return;
    if (!opened) {
      void mainWindow.promise.then(() => show(route));
      return;
    }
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

  async function finish(switching: Promise<void>) {
    keys.reset();
    children.destroy();
    devices.reset();
    const previews = preview.close();
    // modes.close() has synchronously barred any new launch. Do not wait
    // for an in-progress start() to become ready before sending close.
    const results = await Promise.allSettled([
      save(),
      previews,
      switching,
      bridge.voice.close(),
      host.close(),
      appearance.healthy(),
    ]);
    if (results.some((result) => result.status === "rejected")) {
      await log.write("shutdown_failed");
      if (!shuttingDown)
        await dialog.showMessageBox(win, { type: "error", message: text.saveError });
    }
    await network.close();
    system.close();
    await stopped(win);
  }
  flow = quitFlow;
  win.on("close", (event) => {
    if (finished) return;
    event.preventDefault();
    if (closing) return;
    if (!opened || !settings.keepInTray) return requestExit();
    if (quitSheet) return;
    if (children.size())
      return void children.drain().then((ok) => {
        if (ok && !win.isDestroyed()) win.close();
      });
    void save();
    void log.write("window_hidden");
    win.hide();
  });
  win.on("query-session-end", (event) => {
    event.preventDefault();
    shutdown();
  });
  win.on("session-end", shutdown);
  win.on("show", windowEvent);
  win.on("hide", () => {
    windowEvent();
    // Restoring a draft from the tray can race an earlier hide notification.
    if (!win.isVisible()) void quitFlow.fallback();
  });
  win.on("minimize", () => {
    if (win.isMinimized()) void quitFlow.fallback();
  });
  win.on("unresponsive", () => {
    unresponsive = true;
    void quitFlow.fallback();
  });
  win.on("responsive", () => {
    unresponsive = false;
  });
  win.on("focus", windowEvent);
  win.on("blur", windowEvent);
  win.on("resize", moved);
  win.on("move", moved);
  screen.on("display-removed", reposition);
  screen.on("display-metrics-changed", reposition);
  nativeTheme.on("updated", applyTheme);
  win.webContents.on("page-title-updated", (event, title) => {
    event.preventDefault();
    if (!win.isDestroyed() && win.webContents.getURL() === home)
      win.setTitle(safeTitle(title, settings.titleStatus));
  });
  // The page cannot read the clipboard. The system menu pastes on the user's own click.
  win.webContents.on(
    "context-menu",
    (_event, { isEditable, editFlags, selectionText, linkURL, dictionarySuggestions }) => {
      const address = mailbox(linkURL, selectionText);
      if (!isEditable && !selectionText.trim() && !address) return;
      const items: Electron.MenuItemConstructorOptions[] = isEditable
        ? [
            { role: "cut", label: text.cut, enabled: editFlags.canCut },
            { role: "copy", label: text.copy, enabled: editFlags.canCopy },
            { role: "paste", label: text.paste, enabled: editFlags.canPaste },
            { type: "separator" },
            { role: "selectAll", label: text.selectAll, enabled: editFlags.canSelectAll },
          ]
        : [{ role: "copy", label: text.copy, enabled: editFlags.canCopy }];
      if (address)
        items.unshift({ label: text.copyAddress, click: () => clipboard.writeText(address) });
      if (isEditable && nativeSession.isSpellCheckerEnabled() && dictionarySuggestions.length)
        items.unshift(
          ...dictionarySuggestions.slice(0, 5).map((word) => ({
            label: word.replaceAll("&", "&&"),
            click: () => win.webContents.replaceMisspelling(word),
          })),
          { type: "separator" },
        );
      Menu.buildFromTemplate(items).popup({ window: win });
    },
  );
  win.webContents.on("render-process-gone", () => {
    void log.write("renderer_failed");
    preview.close();
    devices.reset();
    void quitFlow.lost();
    dirty = false;
    quitSheet = false;
    const restart = () => {
      if (!closing && !replacing) rendererRecovery.crashed();
    };
    if (
      !closing &&
      !replacing &&
      settings.cssEnabled &&
      settings.appearance?.styleMode === "advanced"
    ) {
      void host
        .call({ service: "settings", method: "set", input: { cssEnabled: false } })
        .then(restart, restart);
    } else restart();
  });
  win.webContents.on("did-finish-load", () => {
    unresponsive = false;
    void win.webContents.insertCSS(
      ".hd{app-region:drag}.hd :is(button,input,select,textarea,a,[role=button]){app-region:no-drag}",
    );
    windowEvent();
  });
  const modes = createModeSwitch(app.isPackaged, {
    current: () => host.realAI,
    available: () =>
      accepting &&
      !host.attached &&
      !dirty &&
      !quitFlow.pending() &&
      !unresponsive &&
      win.isVisible() &&
      !win.isMinimized() &&
      !children.size() &&
      bridge.canSwitch(),
    count: system.count,
    prompt,
    async stop() {
      accepting = false;
      replacing = true;
      preview.close();
      devices.reset();
      system.load([]);
      await host.close();
    },
    start: (enabled) => host.start(config(enabled)),
    remember: (enabled) => rememberMode(dataDir, enabled),
    async reload() {
      // Only a newly committed document may use the replacement worker.
      const resume = () => {
        replacing = false;
        if (!closing) accepting = true;
      };
      win.webContents.once("did-navigate", resume);
      try {
        await win.loadURL(home);
      } catch {
        if (!closing) rendererRecovery.crashed();
      }
    },
    failed(recovered) {
      void log.write("engine_failed");
      void prompt({
        type: "error",
        message: recovered ? text.modeFailed : text.modeSaveFailed,
      }).finally(() => {
        if (!recovered) quitFlow.shutdown();
      });
    },
  });
  const bridge = attachBridge({
    network: network.handlers,
    windows: children,
    prompts,
    win,
    host,
    system,
    preview,
    devices,
    log,
    dataDir,
    settings: () => settings,
    setRealAI: modes.change,
    async transitionService(restart, change) {
      if (!accepting || replacing || closing || quitFlow.pending()) throw new ServiceError("busy");
      replacing = true;
      accepting = false;
      system.pause();
      try {
        await host.close();
        if (closing) throw new ServiceError("cancelled");
        await change();
        if (!closing) await host.start(undefined, restart ? "attach" : "own");
      } catch (error) {
        if (!closing) await host.start().catch(() => recovery.crashed());
        throw error;
      } finally {
        replacing = false;
        if (!closing) accepting = true;
      }
    },
    quit: () => {
      if (children.size())
        void children.drain().then((ok) => {
          if (ok) quitFlow.fromUI();
        });
      else quitFlow.fromUI();
    },
    quitReady: quitFlow.ready,
    quitSheet(visible, editing) {
      dirty = editing;
      quitSheet = visible;
      quitFlow.sheet(visible);
    },
    appearanceReady() {
      void appearance.healthy().catch(() => {});
    },
    accepting: () => accepting,
  });
  const remembered = app.isPackaged && (await readRealAI(dataDir));
  if (closing) return;
  if (remembered) {
    try {
      await host.start(config(true));
    } catch (error) {
      if (
        error instanceof ServiceError &&
        ["host_version", "host_mode", "managed_policy"].includes(error.code)
      )
        throw error;
      if (closing) return;
      await rememberMode(dataDir, false);
      if (closing) return;
      await host.start(config(false));
      if (closing) return;
      void log.write("engine_failed");
      void prompt({ type: "error", message: text.modeFailed });
    }
  } else await host.start();
  if (closing) return;
  await applyTheme();
  if (closing) return;
  accepting = true;
  await win.loadURL(home);
  if (closing) return;
  opened = true;
  if (saved?.maximized) win.maximize();
  win.show();
  mainWindow.resolve(show);
  if (appearance.disabled) void disableStyle(true);
  void log.write("window_open");
}

const launchFolder = folderArgument(process.argv.slice(1), process.cwd());
if (!app.requestSingleInstanceLock({ folder: launchFolder ?? "" })) app.quit();
else if (headless)
  void app
    .whenReady()
    .then(() => background(dataDir, __dirname, log))
    .catch(() => app.exit(1));
else {
  void log.write("start");
  app.on("before-quit", (event) => {
    if (finished) return;
    event.preventDefault();
    requestExit();
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  // Electron can deliver a second launch after ready, while start() is still
  // awaiting disk or engine I/O. Never reveal a half-initialized window.
  const activate = () => void mainWindow.promise.then((show) => show());
  prompts.listen(
    app,
    process.argv.slice(1),
    () => void mainWindow.promise.then((show) => show({ type: "prompt_available" })),
    (taskId) =>
      void mainWindow.promise.then((show) => {
        if (!detached?.focus(taskId)) show({ type: "go", to: "task", taskId });
      }),
  );
  async function openFolder(path: string) {
    try {
      const folder = await selectedFolder(path, dataDir);
      prompts.folder(folder);
      const show = await mainWindow.promise;
      show({ type: "prompt_available" });
    } catch {
      await mainWindow.promise;
      if (!closing)
        void dialog.showMessageBox({
          type: "warning",
          message: "打不开这个文件夹，请检查它是否存在，或在新建任务里重新选择。",
          detail: path,
        });
    }
  }
  if (launchFolder) void openFolder(launchFolder);
  app.on("activate", activate);
  app.on("second-instance", (_event, _args, _cwd, data) => {
    if (
      data &&
      typeof data === "object" &&
      "folder" in data &&
      typeof data.folder === "string" &&
      data.folder
    )
      void openFolder(data.folder);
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
    .catch(async (error) => {
      if (closing) return;
      await log.write("engine_failed");
      if (closing) return;
      const reason = error instanceof ServiceError ? error.code : "";
      const note =
        reason.startsWith("policy_") || reason === "managed_policy"
          ? `组织规则不允许启动或无法验证。请让管理员检查规则来源、文件权限和有效期。\n${policyLocation()}`
          : reason === "host_version" || reason === "host_mode"
            ? "后台服务与桌面软件的版本或 AI 模式不同。请用同一份软件重新启动后台服务，或先停止后台再打开桌面。"
            : text.startupNote;
      dialog.showErrorBox(text.startup, note);
      app.exit(1);
    });
}
