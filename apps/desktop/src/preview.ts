import { randomUUID } from "node:crypto";
import {
  type Handlers,
  type PreviewState,
  ServiceError,
  type ShellApi,
} from "@olivercode/contracts";
import { type BrowserWindow, dialog, session, type WebContents, WebContentsView } from "electron";
import { isolated, lockContents, lockSession } from "./pages.ts";
import { isWeb, previewRequest, webAddress } from "./policy.ts";
import { text } from "./text.ts";
import { fitPreview, type Rect } from "./window-state.ts";

type Preview = {
  id: string;
  url: string;
  view: WebContentsView;
  bounds?: Rect;
  visible: boolean;
  error?: string;
  zoom: number;
};
type Methods = Handlers<typeof ShellApi>;
type PreviewApi = Pick<Methods, Extract<keyof Methods, `preview${string}`>>;
const done = { ok: true } as const;

// Bounds can arrive in different frames while columns resize. Give each pixel to
// just one preview until the renderer has finished moving all of them.
function clip(rect: Rect, other: Rect) {
  const { x, y, width, height } = rect;
  const right = x + width,
    bottom = y + height;
  const endX = other.x + other.width,
    endY = other.y + other.height;
  if (right <= other.x || bottom <= other.y || x >= endX || y >= endY) return rect;
  return [
    { ...rect, width: other.x - x },
    { ...rect, x: endX, width: right - endX },
    { ...rect, height: other.y - y },
    { ...rect, y: endY, height: bottom - endY },
  ]
    .filter((r) => r.width > 0 && r.height > 0)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

export function createPreview(
  win: BrowserWindow,
  publish: (state: PreviewState) => void,
  attachKeys: (contents: WebContents) => void,
) {
  const pages = new Map<string, Preview>();
  let blocked = true;
  function layout() {
    const [width = 0, height = 0] = win.getContentSize();
    const occupied: Rect[] = [];
    for (const page of pages.values()) {
      let rect =
        !blocked && page.visible && page.bounds && width > 0 && height > 0
          ? fitPreview(page.bounds, width, height)
          : undefined;
      for (const other of occupied) {
        if (!rect) break;
        rect = clip(rect, other);
      }
      if (rect) {
        occupied.push(rect);
        page.view.setBounds(rect);
      }
      page.view.setVisible(!!rect);
    }
  }
  win.on("resize", layout);
  // Chromium shares zoom per origin within a session. Keep a bounded pool of
  // non-persistent partitions so two views of localhost can zoom independently.
  const pool: Electron.Session[] = [];
  function partition() {
    const free = pool.find(
      (session) => ![...pages.values()].some((page) => page.view.webContents.session === session),
    );
    if (free) return free;
    const separate = session.fromPartition(`preview-${randomUUID()}`, { cache: false });
    lockSession(separate);
    separate.setSpellCheckerEnabled(false);
    separate.webRequest.onBeforeRequest(({ url, resourceType }, complete) => {
      complete({ cancel: !previewRequest(url, resourceType) });
    });
    separate.on("will-download", (event, item, source) => {
      if (
        blocked ||
        !Array.from(pages.values()).some(
          (p) => p.view.webContents === source && p.visible && p.view.getVisible(),
        ) ||
        !isWeb(item.getURL()) ||
        dialog.showMessageBoxSync(win, {
          type: "question",
          message: text.download,
          detail: new URL(item.getURL()).origin,
          buttons: [text.cancel, text.choose],
          defaultId: 0,
          cancelId: 0,
        }) !== 1
      ) {
        event.preventDefault();
        return;
      }
      // Without setSavePath Chromium always shows the native save dialog.
      item.setSaveDialogOptions({ title: text.choose });
    });
    pool.push(separate);
    return separate;
  }
  function lookup(id: string) {
    const page = pages.get(id);
    if (!page) throw new ServiceError("preview_missing");
    return page;
  }
  function state(page: Preview): PreviewState {
    const wc = page.view.webContents;
    const url = wc.getURL();
    return {
      previewId: page.id,
      url: isWeb(url) ? url : page.url,
      title: wc.getTitle().slice(0, 512),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: page.error,
    };
  }
  function close(page: Preview) {
    if (pages.get(page.id) !== page) return;
    pages.delete(page.id);
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(page.view);
      layout();
    }
    if (!page.view.webContents.isDestroyed())
      page.view.webContents.close({ waitForBeforeUnload: false });
  }
  function create(id: string, url: string) {
    if (pages.size >= 6) throw new ServiceError("preview_limit");
    const view = new WebContentsView({ webPreferences: { ...isolated, session: partition() } });
    const page: Preview = { id, view, url, zoom: 1, visible: false };
    pages.set(id, page);
    view.setVisible(false);
    win.contentView.addChildView(view);
    const wc = view.webContents;
    lockContents(wc, isWeb);
    attachKeys(wc);
    function update() {
      if (pages.get(id) === page && !wc.isDestroyed()) publish(state(page));
    }
    wc.on("did-start-loading", () => {
      page.error = undefined;
      update();
    });
    wc.on("did-stop-loading", update);
    wc.on("did-navigate", () => {
      wc.setZoomFactor(page.zoom);
      update();
    });
    wc.on("did-navigate-in-page", update);
    wc.on("page-title-updated", update);
    wc.on("did-fail-load", (_event, code, _desc, _url, main) => {
      if (main && code !== -3) {
        page.error = "load_failed";
        update();
      }
    });
    wc.on("render-process-gone", () => {
      page.error = "preview_crashed";
      update();
      close(page);
    });
    wc.on("destroyed", () => {
      if (pages.get(id) === page) close(page);
    });
    return page;
  }

  const handlers: PreviewApi = {
    async previewOpen({ previewId, url }) {
      const address = webAddress(url);
      const page = pages.get(previewId) ?? create(previewId, address);
      page.url = address;
      page.error = undefined;
      void page.view.webContents.loadURL(address).catch(() => {
        if (
          pages.get(previewId) === page &&
          page.url === address &&
          !page.view.webContents.isDestroyed()
        ) {
          page.error = "load_failed";
          publish(state(page));
        }
      });
      return { ...state(page), url: address, loading: true };
    },
    async previewBounds({ previewId, bounds, visible, zoom }) {
      const page = lookup(previewId);
      if (zoom < 0.25 || zoom > 5) throw new ServiceError("invalid_zoom");
      if (visible && !page.visible && [...pages.values()].filter((p) => p.visible).length >= 4)
        throw new ServiceError("preview_visible_limit");
      page.zoom = zoom;
      page.view.webContents.setZoomFactor(zoom);
      page.bounds = bounds;
      page.visible = visible;
      layout();
      return done;
    },
    async previewAct({ previewId, action }) {
      const wc = lookup(previewId).view.webContents;
      if (action === "reload") wc.reload();
      if (action === "stop") wc.stop();
      if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      if (action === "forward" && wc.navigationHistory.canGoForward())
        wc.navigationHistory.goForward();
      return done;
    },
    async previewShot({ previewId }) {
      const page = lookup(previewId);
      const requireVisible = () => {
        if (blocked || pages.get(previewId) !== page || !page.visible || !page.view.getVisible())
          throw new ServiceError("preview_hidden");
      };
      requireVisible();
      const image = await page.view.webContents.capturePage();
      requireVisible();
      if (image.isEmpty()) throw new ServiceError("preview_empty");
      return { data: image.toPNG().toString("base64") };
    },
    async previewClose({ previewId }) {
      const page = pages.get(previewId);
      if (page) close(page);
      return done;
    },
  };
  return {
    handlers,
    layer(value: boolean) {
      blocked = value;
      layout();
    },
    close() {
      blocked = true;
      for (const page of pages.values()) close(page);
    },
  };
}
