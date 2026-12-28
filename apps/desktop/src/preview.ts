import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import {
  type AppSettings,
  type BrowserApi,
  BrowserDisplay,
  type BrowserReply,
  type BrowserRequest,
  effectiveSettings,
  type Handlers,
  type PreviewState,
  ServiceError,
  type Task,
} from "@olivercode/contracts";
import {
  BrowserWindow,
  type DownloadItem,
  dialog,
  Menu,
  nativeImage,
  type Session,
  type WebContents,
  WebContentsView,
} from "electron";
import { backgroundImage, mask, masks } from "./browser/capture.ts";
import { clips } from "./browser/clips.ts";
import { consent } from "./browser/consent.ts";
import {
  actOnPage,
  appendLog,
  Control,
  deny,
  type Grant,
  portion,
  testSite,
  thumbnail,
  untrusted,
} from "./browser/control.ts";
import { dialogs } from "./browser/dialogs.ts";
import { appearance, clip, place } from "./browser/display.ts";
import {
  authentication,
  development,
  history,
  idleMs,
  loopback,
  maxLive,
  maxTabs,
  maxVisible,
} from "./browser/history.ts";
import { isolatedRead, scan } from "./browser/inspect.ts";
import { profiles } from "./browser/profiles.ts";
import { loginWindow, secureSession } from "./browser/sites.ts";
import type { BrowserBridge } from "./browser/transport.ts";
import { isolated, lockContents } from "./pages.ts";
import { isWeb, webAddress } from "./policy.ts";

import { fitPreview, type Rect } from "./window-state.ts";

type Tab = {
  id: string;
  taskId?: string;
  identity: string;
  url: string;
  title: string;
  view?: WebContentsView;
  bounds?: Rect;
  visible: boolean;
  restore: boolean;
  error?: string;
  display: BrowserDisplay;
  find?: PreviewState["find"];
  used: number;
  revision: number;
  epoch: number;
  idle?: NodeJS.Timeout;
  theme?: ReturnType<typeof appearance>;
  child?: BrowserWindow;
  login?: boolean;
  testing?: string;
  privateGroup?: string;
  playing?: boolean;
  consent?: boolean;
  blocked?: string;
  notice?: string;
  paused?: Grant;
  point?: PreviewState["point"];
  dialogs?: Awaited<ReturnType<typeof dialogs>>;
  logs?: string[];
  failures?: string[];
  permit?: { until: number; origin: string };
  draft?: string;
  verify?: boolean;
  armed?: number;
  popup?: BrowserWindow;
  download?: PreviewState["download"];
  item?: DownloadItem;
  styled?: boolean;
  recording?: boolean;
  click?: { x: number; y: number };
  key?: string;
  keys?: boolean;
  recordOnce?: { grant: Grant; keys: boolean };
};
const done = { ok: true } as const;
export function createPreview(
  win: BrowserWindow,
  publish: (state: PreviewState) => void,
  attachKeys: (wc: WebContents) => void,
  root?: string,
  notify: (taskId: string) => void = () => {},
) {
  // Each task drives its own page. One task's test never blocks another's.
  const controls = new Map<string, Control>();
  function controlOf(taskId = "") {
    const control = controls.get(taskId) ?? new Control();
    controls.set(taskId, control);
    return control;
  }
  const holds = (g: Grant) => controls.get(g.taskId)?.current === g;
  function grantOf(t: Pick<Tab, "id" | "taskId">) {
    const g = controls.get(t.taskId ?? "")?.current;
    return g?.previewId === t.id ? g : undefined;
  }
  const requests = consent(notify);
  const opening = new Set<string>();
  const tasks = new Map<string, Pick<Task, "turnId" | "state" | "projectDir">>();
  let settings: AppSettings | undefined;
  type Scope = Pick<Grant, "taskId" | "turnId">;
  function access(scope: Scope) {
    const task = tasks.get(scope.taskId);
    // Waiting for an answer is still the same turn, and so is a locked screen: long
    // tasks run while people are away. The page may keep talking to its server.
    if (
      !settings ||
      !["running", "awaiting_approval", "awaiting_answer"].includes(task?.state ?? "") ||
      task?.turnId !== scope.turnId
    )
      return "off";
    return effectiveSettings(settings, task.projectDir, scope.taskId).browserAccess;
  }
  function allowed(g: Scope) {
    return access(g) !== "off";
  }
  function invalidate(id?: string, turn?: string) {
    const match = (g: Scope) => (!id || g.taskId === id) && (!turn || turn === g.turnId);
    if (!turn) requests.clear(id);
    else if (id) requests.cancel({ taskId: id, turnId: turn });
    for (const { current: g } of controls.values()) if (g && match(g)) revoke(lookup(g.previewId));
    for (const t of tabs.values())
      if (t.paused && match(t.paused)) {
        t.paused = undefined;
        update(t);
      }
  }
  function take(t?: Tab) {
    if (!t) {
      invalidate();
      return;
    }
    const g = grantOf(t);
    if (!g) return;
    revoke(t);
    t.paused = { ...g };
    update(t);
  }
  const video = clips(root);
  const tabs = new Map<string, Tab>();
  let serial = 0,
    lifetime = 0,
    blocked = true,
    hidden = false,
    locked = false;
  let store = history(root, false);
  let people = profiles(root, false, partition);
  let realMode = false;
  let loading: Promise<void> | undefined;
  let saving = Promise.resolve();
  function remember() {
    store.schedule(() =>
      [...tabs.values()].flatMap((t) =>
        t.taskId && t.identity !== "private" && !t.login && !t.testing
          ? [{ taskId: t.taskId, url: t.url, title: t.title }]
          : [],
      ),
    );
  }
  function load() {
    const generation = lifetime;
    loading ??= saving
      .catch(() => {})
      .then(async () => {
        await people.methods(tabs, close).previewProfiles();
        return store.load();
      })
      .then((items) => {
        if (generation !== lifetime) throw new ServiceError("preview_expired");
        for (const item of items) {
          const id = randomUUID();
          tabs.set(id, {
            ...item,
            id,
            identity: "task",
            display: BrowserDisplay.parse({}),
            restore: true,
            visible: false,
            used: 0,
            revision: 0,
            epoch: 0,
          });
        }
      });
    return loading;
  }
  function lookup(id: string) {
    const tab = tabs.get(id);
    if (!tab) throw new ServiceError("preview_missing");
    return tab;
  }
  function live(t: Tab) {
    if (!t.view || t.view.webContents.isDestroyed()) throw new ServiceError("preview_missing");
    return t.view.webContents;
  }
  function state(t: Tab): PreviewState {
    const wc = t.view?.webContents;
    const confidential = t.login || (!development(t.url) && authentication(t.url));
    return {
      previewId: t.id,
      taskId: t.taskId,
      identity: t.identity,
      display: t.display,
      revision: t.revision,
      url: confidential
        ? new URL(t.url).origin
        : authentication(t.url)
          ? new URL(t.url).origin + new URL(t.url).pathname
          : t.url,
      title: confidential ? new URL(t.url).host : t.title,
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      error: t.error,
      find: t.find,
      detached: !!t.child,
      recording: !!t.recording,
      testing: !!t.testing,
      download: t.download,
      phase: t.restore ? "restore" : wc ? "live" : "sleep",
      draft: t.draft,
      blockedPopup: t.blocked ? new URL(t.blocked).origin : undefined,
      notice: t.notice,
      paused: !!t.paused,
      point: t.point,
      controller: t.login ? "login" : grantOf(t) ? "ai" : t.verify ? "verify" : "user",
    };
  }
  function update(t: Tab, extra: Partial<PreviewState> = {}) {
    if (tabs.get(t.id) !== t || t.view?.webContents.isDestroyed()) return;
    t.revision++;
    publish({ ...state(t), ...extra });
    if (t.testing && t.taskId) notify(t.taskId);
  }
  function visible(t: Tab) {
    return (
      !hidden &&
      !locked &&
      !blocked &&
      tabs.get(t.id) === t &&
      t.visible &&
      !!t.view?.getVisible() &&
      !t.view.webContents.isDestroyed()
    );
  }
  function guard(t: Tab) {
    if (!visible(t)) throw new ServiceError("preview_hidden");
  }
  function stopHints(t: Tab) {
    t.key = undefined;
    t.click = undefined;
    if (t.keys && t.view && !t.view.webContents.isDestroyed())
      void isolatedRead(t.view.webContents, { kind: "keys", enabled: false }).catch(() => {});
    t.keys = false;
  }
  function revoke(t: Tab) {
    t.epoch++;
    const g = grantOf(t);
    if (g) {
      requests.cancel(g);
      t.permit = undefined;
      t.dialogs?.dispose();
      t.dialogs = undefined;
      t.paused = undefined;
      t.verify = controlOf(g.taskId).stop();
      media(t, false);
      update(t);
    }
    if (t.recording) {
      t.recording = false;
      stopHints(t);
      update(t);
    }
    if (t.styled && t.view && !t.view.webContents.isDestroyed()) {
      t.styled = false;
      void isolatedRead(t.view.webContents, { kind: "reset" }).catch(() => {});
    }
  }
  async function check(t: Tab, epoch: number, ai?: Grant) {
    if (ai) {
      if (!holds(ai) || !allowed(ai) || !t.testing || testSite(live(t).getURL()) !== ai.origin)
        deny();
    } else guard(t);
    if (t.epoch !== epoch || live(t).isLoadingMainFrame?.())
      throw new ServiceError("preview_expired");
    return live(t);
  }
  async function capture(t: Tab, ai?: Grant, phone = false) {
    const epoch = t.epoch;
    const wc = await check(t, epoch, ai);
    const before = await masks(wc);
    if (before.boxes.length) {
      if (ai || phone) throw new ServiceError("preview_login");
      if (!development(t.url) && !t.consent) {
        const result = await dialog.showMessageBox(win, {
          message: "画面里有密码或验证码输入框，仍要截取？",
          detail: `${new URL(t.url).origin} · 输入框会遮盖，本页只问一次。`,
          buttons: ["取消", "允许"],
          defaultId: 0,
          cancelId: 0,
        });
        await check(t, epoch, ai);
        if (result.response !== 1) deny();
        t.consent = true;
      }
    }
    await check(t, epoch, ai);
    const image = ai && !visible(t) ? await backgroundImage(wc, before) : await wc.capturePage();
    const after = await masks(wc);
    await check(t, epoch, ai);
    if (after.boxes.length && (phone || ai || (!development(t.url) && !t.consent)))
      throw new ServiceError("preview_login");
    if (image.isEmpty()) throw new ServiceError("preview_empty");
    if (t.recording && t.keys) t.key = after.key ?? before.key;
    return mask(image, before, after);
  }
  function dock(t: Tab) {
    const child = t.child;
    if (!child) return;
    t.child = undefined;
    if (t.view && !child.isDestroyed()) child.contentView.removeChildView(t.view);
    if (t.view && !win.isDestroyed()) win.contentView.addChildView(t.view);
    if (!child.isDestroyed()) child.destroy();
    revoke(t);
    layout();
    update(t);
  }
  function detach(t: Tab) {
    if (t.child) return dock(t);
    guard(t);
    if (!t.view) return;
    revoke(t);
    const child = new BrowserWindow({
      width: 860,
      height: 680,
      minWidth: 320,
      minHeight: 240,
      title: t.title || new URL(t.url).origin,
      show: false,
      autoHideMenuBar: true,
      webPreferences: isolated,
    });
    t.child = child;
    win.contentView.removeChildView(t.view);
    child.contentView.addChildView(t.view);
    child.on("close", (event) => {
      event.preventDefault();
      dock(t);
    });
    child.on("resize", layout);
    child.on("minimize", () => dock(t));
    child.show();
    layout();
    update(t);
  }
  function sleep(t: Tab, notify = true) {
    clearTimeout(t.idle);
    t.idle = undefined;
    const view = t.view;
    if (!view) return;
    revoke(t);
    t.dialogs?.dispose();
    t.dialogs = undefined;
    t.paused = undefined;
    t.playing = false;
    t.consent = false;
    t.blocked = undefined;
    t.popup?.destroy();
    t.armed = undefined;
    t.visible = false;
    t.theme?.("system");
    t.theme = undefined;
    if (t.child) dock(t);
    t.view = undefined;
    t.find = undefined;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    if (notify) update(t);
  }
  function protectedTab(t: Tab) {
    return (
      !t.view ||
      tabs.get(t.id) !== t ||
      (!hidden && !locked && t.visible) ||
      !!t.popup ||
      !!t.item ||
      !!t.recording ||
      !!t.playing ||
      !!t.view.webContents.isCurrentlyAudible?.() ||
      !!grantOf(t) ||
      !!t.paused
    );
  }
  async function trySleep(t: Tab) {
    if (protectedTab(t)) return false;
    const wc = live(t),
      epoch = t.epoch;
    if (
      (await isolatedRead(wc, { kind: "dirty" }).catch(() => true)) !== false ||
      t.epoch !== epoch ||
      protectedTab(t) ||
      t.view?.webContents !== wc
    )
      return false;
    sleep(t);
    return true;
  }
  function idle(t: Tab) {
    if (t.idle || !t.taskId || !t.view) return;
    t.idle = setTimeout(() => {
      t.idle = undefined;
      void trySleep(t).then((slept) => {
        if (!slept && t.view && !visible(t)) idle(t);
      });
    }, idleMs).unref();
  }
  function media(t: Tab, shown: boolean) {
    const enabled = shown && (!t.testing || !!grantOf(t));
    t.theme?.(enabled ? t.display.appearance : "system");
  }
  function layout() {
    if (win.isDestroyed()) return;
    const [width = 0, height = 0] = win.getContentSize();
    const occupied: Rect[] = [];
    for (const t of tabs.values()) {
      const view = t.view;
      if (!view || view.webContents.isDestroyed()) continue;
      let rect =
        !blocked && !hidden && !locked && t.visible && t.bounds && width > 0 && height > 0
          ? fitPreview(t.bounds, width, height)
          : undefined;
      if (t.child) {
        const [w = 0, h = 0] = t.child.getContentSize();
        if (rect) rect = { x: 0, y: 0, width: w, height: h };
      } else {
        for (const other of occupied) {
          if (!rect) break;
          rect = clip(rect, other);
        }
        if (rect) occupied.push(rect);
      }
      if (rect) {
        place(view, rect, t.display, !t.taskId);
        clearTimeout(t.idle);
        t.idle = undefined;
      } else {
        if (view.getVisible() && !grantOf(t)) revoke(t);
        if (!blocked || !t.visible || hidden || locked) idle(t);
      }
      view.setVisible(!!rect);
      media(t, !!rect);
    }
  }
  win.on("resize", layout);
  win.on("move", layout);
  const hide = () => {
    hidden = true;
    layout();
  };
  const show = () => {
    hidden = false;
    layout();
  };
  win.on("hide", hide);
  win.on("minimize", hide);
  win.on("show", show);
  win.on("restore", show);
  function close(t: Tab, notify = true) {
    t.item?.cancel();
    sleep(t, false);
    if (notify) update(t, { phase: "closed" });
    tabs.delete(t.id);
    void video.clear(t.id).catch(() => {});
    people.release(t, tabs.values());
    if (notify) {
      remember();
      layout();
    }
  }
  async function authorizeSite(t: Tab, g: Grant, origin: string) {
    if (g.origin === origin) return;
    await requests.site(access(g), g, origin);
    if (!holds(g) || !allowed(g)) deny();
    g.origin = origin;
    t.logs = [];
    t.failures = [];
    t.permit = undefined;
    update(t);
  }
  function partition(separate: Session, testing?: string) {
    secureSession(
      separate,
      win,
      (wc) => (wc ? [...tabs.values()].find((t) => t.view?.webContents === wc) : undefined),
      visible,
      update,
      testing,
      async (t, req) => {
        const g = grantOf(t);
        if (!g) return !t.testing || visible(t);
        if (!allowed(g)) return false;
        const origin = testSite(req.url);
        // Claim this one write before a cross-site confirmation can suspend it.
        if (
          !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
          !(loopback(g.origin) && loopback(req.url))
        ) {
          const grant = t.permit;
          if (!grant || grant.until < Date.now() || grant.origin !== origin) return false;
          t.permit = undefined;
        }
        if (req.resourceType === "mainFrame") {
          if (!origin) return false;
          await authorizeSite(t, g, origin);
        }
        return holds(g) && !!allowed(g);
      },
      (t, method, url, reason) => {
        if (grantOf(t) && testSite(url)) {
          t.failures ??= [];
          appendLog(t.failures, `${method} ${url} · ${reason}`);
        }
      },
    );
  }
  async function wake(t: Tab) {
    if (t.view) return live(t);
    while ([...tabs.values()].filter((p) => p.view).length >= maxLive) {
      let slept = false;
      for (const candidate of [...tabs.values()].sort((a, b) => a.used - b.used)) {
        if (await trySleep(candidate)) {
          slept = true;
          break;
        }
      }
      if (t.view) return live(t);
      if (!slept) throw new ServiceError("preview_limit");
    }
    if (tabs.get(t.id) !== t) throw new ServiceError("preview_expired");
    const view = new WebContentsView({
      webPreferences: {
        ...isolated,
        devTools: !t.testing,
        disableDialogs: !t.testing,
        session: people.get(t),
      },
    });
    t.view = view;
    t.restore = false;
    t.used = ++serial;
    view.setVisible(false);
    win.contentView.addChildView(view);
    const wc = view.webContents;
    if (!t.testing) t.theme = appearance(wc);
    else {
      view.setBounds({ x: 0, y: 0, width: 1024, height: 768 });
      wc.on("console-message", (details) => {
        if (details.level === "error" && grantOf(t)) {
          t.logs ??= [];
          appendLog(t.logs, details.message);
        }
      });
    }
    lockContents(wc, isWeb);
    attachKeys(wc);
    if (!t.testing)
      loginWindow(
        win,
        wc,
        t,
        () => visible(t),
        (url) => void sibling(t, url),
        () => update(t),
      );
    const ours = () => t.view === view && !wc.isDestroyed();
    function refresh() {
      if (!ours()) return;
      const url = wc.getURL();
      if (isWeb(url)) t.url = url;
      t.title = wc.getTitle().slice(0, 512);
      media(t, visible(t));
      update(t);
      remember();
    }
    wc.on("did-start-loading", () => {
      if (ours()) {
        t.error = undefined;
        update(t);
      }
    });
    wc.on("did-start-navigation", (e) => {
      if (!ours() || !e.isMainFrame) return;
      if (!e.isSameDocument) {
        t.consent = false;
        t.playing = false;
        t.blocked = undefined;
        t.armed = undefined;
        if (!t.testing) revoke(t);
        else t.epoch++;
      }
      t.find = undefined;
    });
    wc.on("dom-ready", () => {
      if (ours()) {
        void isolatedRead(wc, { kind: "watch" }).catch(() => {});
        if (t.keys && t.recording)
          void isolatedRead(wc, { kind: "keys", enabled: true }).catch(() => {});
      }
    });
    wc.on("media-started-playing", () => {
      if (ours()) t.playing = true;
    });
    wc.on("media-paused", () => {
      if (ours()) t.playing = false;
    });
    wc.on("did-stop-loading", () => {
      refresh();
    });
    wc.on("did-navigate", () => {
      if (ours()) {
        // Hidden macOS views have a zero-sized document until the widget commits.
        if (t.testing && !t.visible)
          place(view, { x: 0, y: 0, width: 1024, height: 768 }, t.display, false);
        layout();
        refresh();
      }
    });
    wc.on("did-navigate-in-page", refresh);
    wc.on("page-title-updated", refresh);
    wc.on("found-in-page", (_e, result) => {
      if (!ours()) return;
      t.find = {
        current: Math.max(0, result.activeMatchOrdinal),
        total: Math.max(0, result.matches),
      };
      update(t);
    });
    wc.on("before-mouse-event", (_e, m) => {
      if (!ours()) return;
      if (m.type === "mouseDown" || m.type === "mouseWheel") take(t);
      if (m.type === "mouseDown") t.armed = Date.now() + 1200;
      if (t.recording && m.type === "mouseDown") {
        const { width, height } = view.getBounds();
        t.click = { x: m.x / width, y: m.y / height };
      }
    });
    wc.on("before-input-event", (event, input) => {
      if (ours() && input.type === "keyDown") {
        take(t);
        if (input.key === "Enter" || input.key === " ") t.armed = Date.now() + 1200;
      }
      if (
        !ours() ||
        input.type !== "keyDown" ||
        input.isComposing ||
        !(input.control || input.meta)
      )
        return;
      const key = input.key.toLowerCase();
      if (key === "f" || key === "l") {
        event.preventDefault();
        win.webContents.focus();
        update(t, { shortcut: key === "f" ? "find" : "address" });
      } else if (key === "r") {
        event.preventDefault();
        if (input.shift) wc.reloadIgnoringCache();
        else wc.reload();
      }
    });
    wc.on("context-menu", () => {
      if (visible(t))
        Menu.buildFromTemplate([
          {
            label: "刷新",
            click: () => {
              if (ours()) wc.reload();
            },
          },
          {
            label: "强制刷新",
            click: () => {
              if (ours()) wc.reloadIgnoringCache();
            },
          },
        ]).popup({ window: t.child ?? win });
    });
    wc.on("did-fail-load", (_event, code, _desc, _url, main) => {
      if (ours() && main && code !== -3) {
        t.error = "load_failed";
        update(t);
      }
    });
    function crashed() {
      if (t.view !== view) return;
      t.error = "preview_crashed";
      sleep(t);
      layout();
    }
    wc.on("render-process-gone", crashed);
    wc.on("destroyed", crashed);
    idle(t);
    return wc;
  }
  async function sibling(t: Tab, url: string) {
    if (!t.taskId || t.testing || !visible(t)) return;
    const id = randomUUID();
    if (
      tabs.size >= maxTabs ||
      [...tabs.values()].filter((p) => p.taskId === t.taskId).length >= 12
    ) {
      t.notice = "标签已满，请先关闭一个标签";
      update(t);
      return;
    }
    const next: Tab = {
      id,
      taskId: t.taskId,
      identity: t.identity,
      privateGroup: t.privateGroup ?? t.id,
      url,
      title: "",
      restore: false,
      visible: false,
      display: t.display,
      epoch: 0,
      used: 0,
      revision: 0,
    };
    tabs.set(id, next);
    try {
      await navigate(next, url);
      update(next, { shortcut: "show" });
    } catch {
      close(next);
      t.notice = "有 5 个标签正在使用，请先关闭一个标签";
      update(t);
    }
  }
  async function navigate(t: Tab, address: string) {
    if (t.testing) {
      revoke(t);
      t.paused = undefined;
    }
    t.url = address;
    t.error = undefined;
    const wc = await wake(t);
    void wc.loadURL(address).catch((e: unknown) => {
      if (
        t.view?.webContents === wc &&
        t.url === address &&
        !wc.isDestroyed() &&
        (e as { code?: string }).code !== "ERR_ABORTED"
      ) {
        t.error = "load_failed";
        update(t);
      }
    });
    remember();
    return { ...state(t), loading: true };
  }

  async function loaded(wc: WebContents) {
    // loadURL resolves at did-finish-load; Chromium can still report a loading
    // main frame until did-stop-loading in the next turn of the event loop.
    if (!wc.isDestroyed() && wc.isLoadingMainFrame())
      await once(wc, "did-stop-loading", { signal: AbortSignal.timeout(2000) });
  }
  async function verifyAI(t: Tab, g: Grant) {
    const wc = await check(t, t.epoch, g);
    // A login page on this computer is the user's own work, and testing it is the point.
    if (loopback(g.origin)) return wc;
    if ((await isolatedRead(wc, { kind: "private" })) !== false) {
      if (holds(g)) {
        take(t);
        t.paused = undefined;
        t.notice = "需要你登录或完成验证，AI 已停止";
        update(t);
      }
      throw new ServiceError("preview_login");
    }
    return wc;
  }
  async function begin(scope: Scope, address: string, signal: AbortSignal, manual?: Grant) {
    const origin = testSite(address);
    if (
      !origin ||
      !allowed(scope) ||
      controlOf(scope.taskId).current ||
      opening.has(scope.taskId) ||
      [...tabs.values()].some((t) => t.paused?.taskId === scope.taskId)
    )
      deny();
    opening.add(scope.taskId);
    const start = lifetime;
    let created: Tab | undefined;
    try {
      await load();
      if (!manual) await requests.site(access(scope), scope, origin);
      if (
        !allowed(scope) ||
        start !== lifetime ||
        signal.aborted ||
        controlOf(scope.taskId).current
      )
        deny();
      if (
        tabs.size >= maxTabs ||
        [...tabs.values()].filter((t) => t.taskId === scope.taskId).length >= 12
      )
        throw new ServiceError("preview_limit");
      const id = randomUUID();
      const t: Tab = {
        id,
        taskId: scope.taskId,
        identity: "task",
        testing: randomUUID(),
        url: address,
        title: "",
        restore: false,
        visible: false,
        display: BrowserDisplay.parse({}),
        used: 0,
        epoch: 0,
        revision: 0,
      };
      const g: Grant = {
        taskId: scope.taskId,
        turnId: scope.turnId,
        previewId: id,
        origin,
        pixels: manual?.pixels ?? true,
        record: manual?.record ?? false,
      };
      created = t;
      tabs.set(id, t);
      const wc = await wake(t);
      if (!allowed(g) || start !== lifetime || signal.aborted) deny();
      controlOf(g.taskId).start(g);
      const active = () => holds(g);
      t.dialogs = dialogs(wc);
      if (!active() || !allowed(g) || signal.aborted) deny();
      update(t, manual ? { shortcut: "show" } : {});
      await t.dialogs.run(async () => {
        await wc.loadURL(address);
        await loaded(wc);
      });
      if (!active() || !allowed(g) || signal.aborted) deny();
      if (!t.dialogs.current) await verifyAI(t, g);
      if (!active() || signal.aborted) deny();
      update(t);
      return untrusted({ opened: true, site: g.origin, dialog: t.dialogs.current });
    } catch (error) {
      if (created && tabs.has(created.id) && !created.paused && !created.notice) close(created);
      throw error;
    } finally {
      opening.delete(scope.taskId);
    }
  }
  async function operate(request: BrowserRequest, signal: AbortSignal) {
    const op = request.operation;
    const control = controlOf(request.taskId);
    if (op.action === "list") {
      if (!allowed(request) || signal.aborted) deny();
      await load();
      if (!allowed(request) || signal.aborted) deny();
      const items = [...tabs.values()]
        .filter(
          (t) =>
            t.taskId === request.taskId && t.identity === "task" && !t.login && testSite(t.url),
        )
        .map((t) => ({
          id: t.id,
          site: testSite(t.url),
          active: control.current?.previewId === t.id,
          temporary: !!t.testing,
          visible: visible(t),
          recording: !!t.recording,
        }));
      return untrusted({ items });
    }
    if (!control.current && (op.action === "open" || op.action === "navigate"))
      return begin(request, webAddress(op.url), signal);
    let closeAfter: string | undefined;
    const result = await control.run(request, signal, async (g, valid) => {
      const t = lookup(g.previewId),
        wc = live(t);
      const current = () => {
        valid();
        if (
          !allowed(g) ||
          !t.testing ||
          t.taskId !== g.taskId ||
          t.identity !== "task" ||
          testSite(wc.getURL()) !== g.origin
        )
          deny();
      };
      current();
      if (op.action === "close") {
        closeAfter = t.id;
        return untrusted({ closed: true });
      }
      if (op.action === "dialog") {
        if (!t.dialogs?.current) throw new ServiceError("preview_expired");
        if (op.accept && !loopback(g.origin) && t.dialogs.current === "confirm") {
          await requests.effect(g, g.origin, "接受网页确认框", []);
          current();
          t.permit = { origin: g.origin, until: Date.now() + 1500 };
        }
        await t.dialogs.answer(op.accept);
        return untrusted({ ok: true });
      }
      if (t.dialogs?.current) return untrusted({ dialog: t.dialogs.current });
      await loaded(wc);
      await verifyAI(t, g);
      current();
      switch (op.action) {
        case "status":
          return untrusted({ site: g.origin, display: t.display, recording: !!t.recording });
        case "shot":
          if (!g.pixels) deny();
          return thumbnail(await capture(t, g));
        case "console":
        case "requests":
          return portion((op.action === "console" ? t.logs : t.failures) ?? [], op.offset);
        case "display":
          t.display = op.display;
          if (!visible(t) && t.view)
            place(t.view, { x: 0, y: 0, width: 1024, height: 768 }, t.display, false);
          layout();
          update(t);
          return untrusted({ ok: true });
        case "record":
        case "stopRecord": {
          const start = op.action === "record";
          const keys = start ? (op.keys ?? settings?.browser.keys ?? false) : false;
          if (!!t.recording === start) return untrusted({ recording: start });
          if (start && (!g.record || (!settings?.browser.keys && keys))) {
            await requests.record(g, g.origin, keys);
            current();
          }
          if (start && !visible(t)) update(t, { shortcut: "show" });
          const wait = async (test: () => boolean) => {
            const until = Date.now() + 5000;
            while (!test()) {
              if (Date.now() >= until) throw new ServiceError("preview_timeout");
              await pause(50);
              current();
            }
          };
          if (start) await wait(() => visible(t));
          current();
          if (start) t.recordOnce = { grant: g, keys };
          try {
            update(t, { shortcut: op.action, recordKeys: keys });
            await wait(() => !!t.recording === start);
            return untrusted({ recording: start });
          } finally {
            t.recordOnce = undefined;
          }
        }
        case "open":
        case "navigate": {
          const url = webAddress(op.url);
          if (!t.dialogs) deny();
          await authorizeSite(t, g, new URL(url).origin);
          valid();
          await t.dialogs.run(async () => {
            await wc.loadURL(url);
            await loaded(wc);
          });
          valid();
          if (t.dialogs.current) return untrusted({ dialog: t.dialogs.current });
          current();
          await verifyAI(t, g);
          return untrusted({ ok: true, site: g.origin });
        }
        default: {
          const epoch = t.epoch;
          if (!t.dialogs) deny();
          const result = await t.dialogs.run(() =>
            actOnPage(op, wc, current, loopback(g.origin), async (plan) => {
              if (plan.file || (plan.effect && !loopback(g.origin))) {
                const destination = testSite(plan.destination) ?? g.origin;
                await requests.effect(
                  g,
                  g.origin,
                  (
                    (plan.file ? "由你从系统窗口选文件，操作「" : "操作「") +
                    plan.name +
                    "」" +
                    (destination === g.origin ? "" : `，提交给 ${destination}`)
                  ).slice(0, 300),
                  plan.fields,
                );
                current();
                if (epoch !== t.epoch) throw new ServiceError("preview_expired");
                if (!plan.file) t.permit = { origin: destination, until: Date.now() + 1500 };
              }
              if (["click", "submit", "check"].includes(op.action)) {
                const { x, y, width, height } = plan.box;
                t.point = {
                  x: Math.round(x + width / 2),
                  y: Math.round(y + height / 2),
                  at: Date.now(),
                };
                update(t);
              }
            }),
          );
          if ("dialog" in result) return untrusted(result);
          return result;
        }
      }
    });
    if (closeAfter) close(lookup(closeAfter));
    return result;
  }
  const browser: BrowserBridge = {
    async picture(request, signal) {
      signal.throwIfAborted();
      async function shot(taskId: string, turnId: string) {
        const tab = [...tabs.values()].find((t) => t.taskId === taskId && visible(t));
        if (!tab || tasks.get(taskId)?.turnId !== turnId) throw new ServiceError("preview_hidden");
        const image = await capture(tab, undefined, true);
        if (tasks.get(taskId)?.turnId !== turnId) throw new ServiceError("preview_expired");
        return image;
      }
      const image =
        "bytes" in request
          ? nativeImage.createFromBuffer(Buffer.from(request.bytes))
          : await shot(request.taskId, request.turnId);
      signal.throwIfAborted();
      if (image.isEmpty()) throw new ServiceError("preview_empty");
      const { width, height } = image.getSize();
      const short =
        Math.max(width, height) > 1280
          ? image.resize(width > height ? { width: 1280 } : { height: 1280 })
          : image;
      return short.toJPEG(82).toString("base64");
    },
    revoke: invalidate,
    async call(request, signal) {
      try {
        return await operate(request, signal);
      } catch (e) {
        const g = controls.get(request.taskId)?.current;
        if (g?.turnId === request.turnId) {
          const t = tabs.get(g.previewId);
          if (t) t.permit = undefined;
        }
        const code = e instanceof ServiceError ? e.code : "";
        const reasons: Record<string, BrowserReply["error"]> = {
          preview_login: "login",
          preview_expired: "changed",
          preview_taken: "taken",
          preview_timeout: "timeout",
          preview_limit: "limit",
          access_denied: "denied",
          busy: "denied",
        };
        return {
          untrusted: "",
          error:
            reasons[code] ?? (e instanceof Error && e.name === "AbortError" ? "timeout" : "failed"),
        };
      }
    },
  };
  const handlers = {
    async previewPending({ taskId }) {
      const t = [...tabs.values()].find(
        (tab) => tab.taskId === taskId && (tab.paused || grantOf(tab)),
      );
      return { prompt: requests.pending(taskId), page: t ? state(t) : undefined };
    },
    async previewAnswer(input) {
      if (!allowed(input)) deny();
      requests.answer(input);
      return done;
    },
    async previewGrant(g) {
      const t = lookup(g.previewId);
      if (
        t.testing ||
        !allowed(g) ||
        t.taskId !== g.taskId ||
        g.origin !== testSite(t.url) ||
        t.identity !== "task" ||
        t.login ||
        t.popup ||
        t.child ||
        t.recording
      )
        deny();
      const wc = await check(t, t.epoch);
      if ((await isolatedRead(wc, { kind: "private" })) !== false) deny();
      await begin(g, t.url, new AbortController().signal, g);
      return done;
    },
    async previewProfiles() {
      return people.methods(tabs, close).previewProfiles();
    },
    async previewProfile(input) {
      return people.methods(tabs, close).previewProfile(input);
    },
    async previewList({ taskId }) {
      await load();
      const owned = [...tabs.values()].filter((t) => t.taskId === taskId);
      return { tabs: owned.map(state), active: owned.sort((a, b) => b.used - a.used)[0]?.id };
    },
    async previewOpen({ previewId: id, taskId, url, identity, display }) {
      const address = webAddress(url);
      if (taskId) await load();
      const old = tabs.get(id);
      if (old && old.taskId !== taskId) throw new ServiceError("preview_expired");
      if (
        !old &&
        (tabs.size >= maxTabs || [...tabs.values()].filter((t) => t.taskId === taskId).length >= 12)
      )
        throw new ServiceError("preview_limit");
      const t: Tab = old ?? {
        id,
        taskId,
        identity: taskId ? people.validate(identity ?? people.default()) : "task",
        url: address,
        title: "",
        restore: false,
        visible: false,
        display: BrowserDisplay.parse(display ?? {}),
        epoch: 0,
        used: 0,
        revision: 0,
      };
      tabs.set(id, t);
      try {
        return await navigate(t, address);
      } catch (error) {
        if (!old) close(t);
        throw error;
      }
    },
    async previewBounds({ previewId, bounds, visible, zoom }) {
      const t = lookup(previewId);
      if (zoom < 0.25 || zoom > 5) throw new ServiceError("invalid_zoom");
      if (visible && !t.visible && [...tabs.values()].filter((p) => p.visible).length >= maxVisible)
        throw new ServiceError("preview_visible_limit");
      if (visible && !t.view && !t.restore && !t.error) await navigate(t, t.url);
      if (!t.view) return done;
      if (visible && !t.visible) t.used = ++serial;
      t.display = { ...t.display, zoom };
      t.bounds = bounds;
      t.visible = visible;
      if (!visible && t.child) dock(t);
      layout();
      return done;
    },
    async previewDisplay({ previewId, display }) {
      const t = lookup(previewId);
      t.display = display;
      layout();
      update(t);
      return done;
    },
    async previewFind({ previewId, text, next, forward }) {
      const wc = live(lookup(previewId));
      if (text) wc.findInPage(text, { findNext: !next, forward });
      else wc.stopFindInPage("clearSelection");
      return done;
    },
    async previewAct({ previewId, action }) {
      const t = lookup(previewId);
      if (action === "continue") {
        const paused = t.paused;
        if (
          !paused ||
          !allowed(paused) ||
          !t.testing ||
          controlOf(t.taskId).current ||
          testSite(live(t).getURL()) !== paused.origin
        )
          deny();
        if (
          (!loopback(paused.origin) &&
            (await isolatedRead(live(t), { kind: "private" })) !== false) ||
          t.paused !== paused ||
          !allowed(paused)
        )
          deny();
        if (testSite(live(t).getURL()) !== paused.origin) deny();
        controlOf(paused.taskId).start({ ...paused });
        try {
          t.dialogs = dialogs(live(t));
        } catch (error) {
          controlOf(paused.taskId).stop();
          throw error;
        }
        t.paused = undefined;
        t.verify = false;
        update(t);
        return done;
      }
      if (action === "take") {
        take(t);
        return done;
      }
      if (action === "cancelDownload") {
        t.item?.cancel();
        t.download = undefined;
        update(t);
        return done;
      }
      if (action === "openPopup" || action === "dismissPopup") {
        const url = t.blocked;
        t.blocked = undefined;
        update(t);
        if (action === "openPopup" && url) await sibling(t, url);
        return done;
      }
      if (action === "login" || action === "endLogin") {
        if (t.testing) deny();
        if (!visible(t)) throw new ServiceError("preview_hidden");
        revoke(t);
        t.login = action === "login";
        t.armed = undefined;
        if (!t.login) t.popup?.destroy();
        media(t, visible(t));
        update(t);
        remember();
        return done;
      }
      if (action === "sleep") {
        sleep(t);
        return done;
      }
      if (action === "restore") {
        await navigate(t, t.url);
        update(t);
        return done;
      }
      const wc = live(t);
      if (action === "detach") detach(t);
      if (action === "devtools") {
        if (t.testing) throw new ServiceError("access_denied");
        if (wc.isDevToolsOpened()) wc.closeDevTools();
        else wc.openDevTools({ mode: "detach" });
      }
      if (action === "force") wc.reloadIgnoringCache();
      if (action === "reload") wc.reload();
      if (action === "stop") wc.stop();
      if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      if (action === "forward" && wc.navigationHistory.canGoForward())
        wc.navigationHistory.goForward();
      return done;
    },
    async previewRecordStart({ previewId, keys }) {
      const t = lookup(previewId);
      const epoch = t.epoch;
      const grant = grantOf(t);
      const once = t.recordOnce;
      if (
        t.identity !== "task" ||
        (t.testing && !(grant && (grant.record || (once?.grant === grant && once.keys === keys))))
      )
        throw new ServiceError("access_denied");
      await check(t, epoch);
      const ticket = await video.start(previewId);
      if (!visible(t) || t.epoch !== epoch || (once && t.recordOnce !== once)) {
        await video.clear(previewId);
        throw new ServiceError("preview_expired");
      }
      t.recording = true;
      t.keys = keys ?? settings?.browser.keys;
      t.key = undefined;
      t.click = undefined;
      if (t.keys) void isolatedRead(live(t), { kind: "keys", enabled: true }).catch(() => {});
      update(t);
      return ticket;
    },
    async previewFrame(ticket) {
      const tab = lookup(ticket.previewId);
      if (!tab.recording || !video.owns(ticket)) throw new ServiceError("preview_expired");
      const image = await capture(tab);
      if (!tab.recording || !video.owns(ticket)) throw new ServiceError("preview_expired");
      const { width, height } = image.getSize();
      const scale = Math.min(1, 1024 / width, 900 / height);
      const frame =
        scale === 1 ? image : image.resize({ width: Math.round(width * scale), quality: "good" });
      const data = frame.toJPEG(78).toString("base64");
      const { key, click } = tab;
      tab.key = undefined;
      tab.click = undefined;
      return { data, key, click };
    },
    async previewRecordWrite(ticket) {
      await video.write(ticket, ticket.data);
      return done;
    },
    async previewRecordReview(ticket) {
      const t = lookup(ticket.previewId);
      const result = await video.review(ticket);
      t.recording = false;
      stopHints(t);
      update(t);
      return result;
    },
    async previewRecordFinish(ticket) {
      const result = await video.finish(ticket, ticket.attach);
      const t = tabs.get(ticket.previewId);
      if (t) {
        t.recording = false;
        stopHints(t);
        update(t);
      }
      return result;
    },
    async previewShot({ previewId }) {
      const image = await capture(lookup(previewId));
      return { data: image.toPNG().toString("base64") };
    },
    async previewFreeze({ previewId }) {
      const t = lookup(previewId);
      const epoch = t.epoch;
      const elements = await scan(await check(t, epoch));
      const image = await capture(t);
      if (t.epoch !== epoch) throw new ServiceError("preview_expired");
      return { ...elements, data: image.toPNG().toString("base64") };
    },
    async previewStyle({ previewId, change }) {
      const tab = lookup(previewId);
      const wc = live(tab);
      if (!change) {
        tab.styled = false;
        await isolatedRead(wc, { kind: "reset" });
        return done;
      }
      const epoch = tab.epoch;
      await check(tab, epoch);
      tab.styled = true;
      if (!(await isolatedRead(wc, { kind: "style", ...change })) || epoch !== tab.epoch)
        throw new ServiceError("preview_expired");
      return done;
    },
    async previewClose({ previewId }) {
      const t = tabs.get(previewId);
      if (t) close(t);
      return done;
    },
  } satisfies Handlers<typeof BrowserApi>;
  return {
    handlers,
    browser,
    take,
    pressure() {
      for (const t of tabs.values()) if (t.view) void trySleep(t);
    },
    task(task: Task) {
      const old = tasks.get(task.taskId);
      if (!["running", "awaiting_approval", "awaiting_answer"].includes(task.state))
        invalidate(task.taskId);
      else if (old?.turnId && old.turnId !== task.turnId) invalidate(task.taskId, old.turnId);
      tasks.set(task.taskId, {
        turnId: task.turnId,
        state: task.state,
        projectDir: task.projectDir,
      });
    },
    settings(next: AppSettings) {
      const before = settings;
      settings = next;
      // Most changes have nothing to do with web pages. Withdraw only what became stricter.
      if (before)
        for (const [taskId, { projectDir }] of tasks) {
          const [was, now] = [before, next].map((s) =>
            ["off", "ask", "local"].indexOf(effectiveSettings(s, projectDir, taskId).browserAccess),
          );
          if ((now ?? 0) < (was ?? 0)) invalidate(taskId);
        }
    },
    layer(value: boolean) {
      blocked = value;
      layout();
    },
    lock(value: boolean) {
      locked = value;
      layout();
    },
    ready(real: boolean, initial: Task[] = []) {
      invalidate();
      tasks.clear();
      for (const task of initial)
        tasks.set(task.taskId, {
          turnId: task.turnId,
          state: task.state,
          projectDir: task.projectDir,
        });
      if (realMode !== real) {
        realMode = real;
        store = history(root, real);
        people = profiles(root, real, partition);
      }
    },
    deleted(taskId: Task["taskId"]) {
      invalidate(taskId);
      tasks.delete(taskId);
      for (const t of tabs.values()) if (t.taskId === taskId) close(t);
    },
    close() {
      lifetime++;
      invalidate();
      blocked = true;
      saving = Promise.all([store.flush(), people.drain(), video.clear()]).then(() => {});
      loading = undefined;
      for (const t of tabs.values()) close(t, false);
      return saving;
    },
  };
}
