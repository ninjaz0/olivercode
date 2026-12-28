import { randomUUID } from "node:crypto";
import { type Handlers, ServiceError, type ShellApi } from "@olivercode/contracts";
import { visualColors, visualPage } from "@olivercode/render";
import { BrowserWindow, session } from "electron";
import { isolated, lockContents, lockSession } from "./pages.ts";
import { atomic } from "./storage.ts";

type Methods = Pick<Handlers<typeof ShellApi>, "showVisual" | "saveVisual">;
type Save = (name: string, extension: string) => Promise<string | null>;

const charts = new WeakMap<BrowserWindow, (dark: boolean) => void>();
export function applyVisualTheme(parent: BrowserWindow, dark: boolean) {
  charts.get(parent)?.(dark);
}

export function visualHandlers(
  parent: BrowserWindow,
  save: Save,
): Methods & {
  showApp(html: string, dark: boolean): Promise<{ ok: true }>;
} {
  let current: BrowserWindow | undefined;
  const partition = session.fromPartition(`chart-${randomUUID()}`, { cache: false });
  lockSession(partition);
  partition.on("will-download", (e) => e.preventDefault());
  // The only document is generated here and loaded through a data URL, with no subresources.
  let documentURL: string | undefined;
  partition.webRequest.onBeforeRequest((request, done) => {
    done({ cancel: request.resourceType !== "mainFrame" || request.url !== documentURL });
  });
  function close() {
    if (current && !current.isDestroyed()) current.destroy();
    current = undefined;
  }
  parent.on("closed", close);
  parent.webContents.on("render-process-gone", close);
  parent.webContents.on("did-start-navigation", (e) => {
    if (e.isMainFrame && !e.isSameDocument) close();
  });
  const viewer = {
    async showDocument(html: string, dark: boolean) {
      if (Buffer.byteLength(html) > 256 * 1024) throw new ServiceError("invalid_visual");
      close();
      const win = new BrowserWindow({
        parent,
        width: 720,
        height: 520,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: dark ? "#1e2026" : "#ffffff",
        webPreferences: {
          ...isolated,
          session: partition,
          javascript: false,
          plugins: false,
          webgl: false,
          spellcheck: false,
        },
      });
      current = win;
      win.setMenu(null);
      const contents = win.webContents;
      const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
      documentURL = url;
      lockContents(contents, (target) => target === documentURL);
      const destroy = () => {
        if (!win.isDestroyed()) win.destroy();
      };
      let deadline = setTimeout(destroy, 5000);
      contents.once("render-process-gone", destroy);
      win.once("unresponsive", destroy);
      win.once("closed", () => {
        clearTimeout(deadline);
        if (current === win) {
          current = undefined;
          charts.delete(parent);
        }
      });
      try {
        await win.loadURL(url);
        if (win.isDestroyed()) throw new ServiceError("closed");
        clearTimeout(deadline);
        deadline = setTimeout(destroy, 120000);
        let theme = dark,
          applied = Promise.resolve("");
        charts.set(parent, (next) => {
          if (theme === next || win.isDestroyed()) return;
          theme = next;
          applied = applied
            .then(async (previous) => {
              if (previous) await contents.removeInsertedCSS(previous);
              return contents.insertCSS(visualColors(next, true));
            })
            .catch(() => "");
        });
        win.show();
        return { ok: true as const };
      } catch {
        destroy();
        throw new ServiceError("visual_failed");
      } finally {
        if (current === win || !current) documentURL = undefined;
      }
    },
  };
  return {
    showApp(html, dark) {
      const policy =
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'; object-src 'none'";
      return viewer.showDocument(
        `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${html}`,
        dark,
      );
    },
    async showVisual({ visual, dark }) {
      return viewer.showDocument(visualPage(visual, dark), dark);
    },
    async saveVisual({ data }) {
      const bytes = Buffer.from(data, "base64");
      if (
        bytes.length < 57 ||
        bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
        bytes.toString("hex", bytes.length - 12) !== "0000000049454e44ae426082" ||
        ![16, 20].every((offset) => {
          const n = bytes.readUInt32BE(offset);
          return n > 0 && n <= 4096;
        })
      )
        throw new ServiceError("invalid_image");
      const path = await save("图表", "png");
      if (!path) return { saved: false };
      await atomic(path, bytes);
      return { saved: true };
    },
  };
}
