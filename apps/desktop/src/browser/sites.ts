import { lstat } from "node:fs/promises";
import { basename } from "node:path";
import type { PreviewState } from "@olivercode/contracts";
import {
  type BrowserWindow,
  type DownloadItem,
  dialog,
  type Session,
  type WebContents,
} from "electron";
import { isolated, lockContents, lockSession } from "../pages.ts";
import { isWeb, localPath, previewRequest } from "../policy.ts";
import { text } from "../text.ts";

type Page = {
  epoch: number;
  login?: boolean;
  testing?: string;
  blocked?: string;
  popup?: BrowserWindow;
  armed?: number;
  download?: PreviewState["download"];
  item?: DownloadItem;
};
const origin = (url: string) => (isWeb(url) ? new URL(url).origin : undefined);
const limit = 1024 ** 3;
export function loginWindow(
  win: BrowserWindow,
  wc: WebContents,
  t: Page,
  can: () => boolean,
  open: (url: string) => void,
  update: () => void,
) {
  wc.setWindowOpenHandler(({ url, features, postBody }) => {
    const gesture = !!t.armed && t.armed >= Date.now() && can();
    t.armed = undefined;
    if (postBody || !isWeb(url)) return { action: "deny" };
    const sized = /(^|[,\s])(width|height)\s*=/i.test(features);
    if (!gesture || t.popup) {
      t.blocked = url;
      update();
      return { action: "deny" };
    }
    if (!sized && !t.login) {
      open(url);
      return { action: "deny" };
    }
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        parent: win,
        autoHideMenuBar: true,
        show: true,
        minWidth: 320,
        minHeight: 240,
        title: new URL(url).origin,
        webPreferences: { ...isolated, devTools: true, session: wc.session },
      },
    };
  });
  wc.on("did-create-window", (popup) => {
    if (!can() || t.popup) {
      popup.destroy();
      return;
    }
    t.popup = popup;
    const child = popup.webContents;
    lockContents(child, isWeb);
    const title = () => {
      const url = child.getURL();
      if (!popup.isDestroyed() && isWeb(url)) {
        const u = new URL(url);
        popup.setTitle(u.origin + u.pathname);
      }
    };
    child.on("page-title-updated", (event) => {
      event.preventDefault();
      title();
    });
    child.on("did-navigate", title);
    child.on("did-navigate-in-page", title);
    popup.once("closed", () => {
      if (t.popup === popup) t.popup = undefined;
    });
  });
}

async function fingerprint(paths: string[]) {
  const list = [];
  for (const path of paths) {
    const f = await lstat(localPath(path));
    if (!f.isFile() || f.nlink !== 1) throw new Error();
    list.push([f.dev, f.ino, f.size, f.ctimeMs, f.mtimeMs]);
  }
  return JSON.stringify(list);
}
export function secureSession<T extends Page>(
  s: Session,
  win: BrowserWindow,
  owner: (wc?: WebContents) => T | undefined,
  visible: (page: T) => boolean,
  update: (page: T) => void,
  testing?: string,
  allowRequest?: (page: T, req: Electron.OnBeforeRequestListenerDetails) => Promise<boolean>,
  failure?: (page: T, method: string, url: string, reason: string) => void,
) {
  lockSession(s);
  s.setSpellCheckerEnabled(false);
  let asking = false;
  async function ask(page: T, message: string, detail: string) {
    if (asking || !visible(page)) return false;
    const epoch = page.epoch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000).unref();
    asking = true;
    try {
      const result = await dialog.showMessageBox(win, {
        type: "question",
        message,
        detail,
        buttons: [text.cancel, "仅这一次"],
        cancelId: 0,
        defaultId: 0,
        signal: controller.signal,
      });
      return (
        !controller.signal.aborted && result.response === 1 && page.epoch === epoch && visible(page)
      );
    } finally {
      asking = false;
      clearTimeout(timer);
    }
  }
  s.setPermissionRequestHandler((wc, permission, answer, details) => {
    const page = owner(wc),
      site = origin(details.requestingUrl);
    if (
      !page ||
      !site ||
      testing ||
      !details.isMainFrame ||
      site !== origin(wc.getURL()) ||
      !["media", "geolocation", "geolocation-approximate"].includes(permission)
    )
      return answer(false);
    const media = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
    const devices =
      permission === "media"
        ? media.map((m) => (m === "audio" ? "麦克风" : "摄像头")).join("、")
        : "位置";
    if (!devices) return answer(false);
    void ask(page, `允许这个网站使用${devices}？`, site).then(
      (allow) => answer(allow && !wc.isDestroyed() && site === origin(wc.getURL())),
      () => answer(false),
    );
  });
  const uploads = new WeakMap<T, Map<string, Promise<boolean>>>();
  async function upload(
    req: Electron.OnBeforeRequestListenerDetails,
    paths: string[],
    blobs: string[],
  ) {
    const wc = req.webContents,
      site = origin(req.url),
      page = owner(wc);
    if (!wc || !page || !site || !visible(page) || paths.length > 30 || blobs.length > 30)
      return false;
    const epoch = page.epoch;
    const before = await fingerprint(paths);
    if (epoch !== page.epoch) return false;
    const key = JSON.stringify([epoch, site, before, blobs]);
    const batch = uploads.get(page) ?? new Map<string, Promise<boolean>>();
    uploads.set(page, batch);
    let consent = batch.get(key);
    if (!consent) {
      const names = paths.map((p) => basename(p).replace(/[\p{Cf}\p{Cc}]/gu, " "));
      if (blobs.length) names.push(`有 ${blobs.length} 个文件无法识别文件名，请核对接收网站。`);
      consent = ask(page, "把这些文件上传到网站？", [site, ...names].join("\n"));
      if (batch.size >= 32) batch.delete(batch.keys().next().value ?? "");
      batch.set(key, consent);
    }
    return (
      (await consent) &&
      before === (await fingerprint(paths)) &&
      page.epoch === epoch &&
      visible(page)
    );
  }
  s.webRequest.onBeforeRequest((req, complete) => {
    if (!previewRequest(req.url, req.resourceType)) return complete({ cancel: true });
    const files = (req.uploadData ?? []).flatMap((block) => (block.file ? [block.file] : []));
    const blobs = (req.uploadData ?? []).flatMap((block) =>
      block.blobUUID ? [block.blobUUID] : [],
    );
    let allowed: Promise<boolean>;
    if (testing) {
      const page = owner(req.webContents);
      if (!page || page.testing !== testing || !allowRequest) return complete({ cancel: true });
      allowed = allowRequest(page, req).then((ok) =>
        ok && files.length ? upload(req, files, blobs) : ok,
      );
    } else {
      if (!files.length && !blobs.length) return complete({});
      allowed = upload(req, files, blobs);
    }
    void allowed.then(
      (ok) => complete({ cancel: !ok }),
      () => complete({ cancel: true }),
    );
  });
  if (testing && failure) {
    s.webRequest.onCompleted((req) => {
      const page = owner(req.webContents);
      if (page && req.statusCode >= 400) failure(page, req.method, req.url, String(req.statusCode));
    });
    s.webRequest.onErrorOccurred((req) => {
      const page = owner(req.webContents);
      if (page) failure(page, req.method, req.url, req.error);
    });
  }
  s.on("will-download", (event, item, source) => {
    const page = owner(source);
    const site = origin(item.getURL());
    const name = item
      .getFilename()
      .replace(/[\p{Cf}\p{Cc}]/gu, " ")
      .slice(0, 180);
    if (!page || testing || !site || page.item || !visible(page) || item.getTotalBytes() > limit)
      return event.preventDefault();
    const epoch = page.epoch;
    if (
      dialog.showMessageBoxSync(win, {
        type: "question",
        message: text.download,
        detail: [
          site,
          name,
          item.getTotalBytes() > 0 ? `${item.getTotalBytes()} B` : "大小未知",
        ].join("\n"),
        buttons: [text.cancel, text.choose],
        defaultId: 0,
        cancelId: 0,
      }) !== 1 ||
      epoch !== page.epoch ||
      !visible(page)
    )
      return event.preventDefault();
    item.setSaveDialogOptions({ title: text.choose });
    page.item = item;
    let at = 0;
    function progress(status: string) {
      if (!page || page.item !== item) return;
      const received = item.getReceivedBytes();
      if (received > limit && status === "progressing") {
        item.cancel();
        return;
      }
      if (status === "progressing" && Date.now() - at < 200) return;
      at = Date.now();
      page.download = {
        name,
        received: Math.max(0, received),
        total: Math.max(0, item.getTotalBytes()),
        status,
      };
      update(page);
    }
    progress("progressing");
    item.on("updated", (_e, status) => progress(status));
    item.once("done", (_e, status) => {
      progress(status);
      page.item = undefined;
    });
  });
}
