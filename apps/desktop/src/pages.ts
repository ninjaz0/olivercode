import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { dictionaries, dictionaryRequest } from "@olivercode/health/desktop";
import { protocol, type Session, session, type WebContents } from "electron";

import { pendingDocument, takeDocument } from "./tool-documents.ts";

const scheme = "olivercode";
export const home = "olivercode://app/index.html";
export const isolated = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  devTools: false,
  disableDialogs: true,
  navigateOnDragDrop: false,
} as const;

export function declareScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

export function lockSession(target: Session) {
  target.setPermissionCheckHandler(() => false);
  target.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  target.setDevicePermissionHandler(() => false);
  target.setDisplayMediaRequestHandler((_request, answer) => answer({}));
}
export function lockContents(contents: WebContents, allowed: (url: string) => boolean) {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && contents.getURL() === home && pendingDocument(event.url)) return;
    if (!allowed(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (!allowed(event.url)) event.preventDefault();
  });
}

const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-elem 'self' 'unsafe-inline'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src olivercode://widget",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "worker-src 'self'",
].join("; ");
const mime: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

export async function serveUI(dir: string, canvas?: () => string) {
  const main = session.defaultSession;
  main.setSpellCheckerEnabled(process.platform === "darwin");
  if (process.platform === "win32") main.setSpellCheckerDictionaryDownloadURL(dictionaries);
  lockSession(main);
  main.on("will-download", (event) => event.preventDefault());
  const assets = new Map([[home, { path: join(dir, "index.html"), type: "text/html" }]]);
  for (const entry of await readdir(join(dir, "assets"), { withFileTypes: true })) {
    const type = mime[extname(entry.name)];
    if (!entry.isFile() || !type) continue;
    assets.set(new URL(`assets/${entry.name}`, home).href, {
      path: join(dir, "assets", entry.name),
      type,
    });
  }
  main.webRequest.onBeforeRequest((request, done) =>
    done({
      cancel:
        !assets.has(request.url) &&
        !(request.resourceType === "subFrame" && pendingDocument(request.url)) &&
        !(
          process.platform === "win32" &&
          main.isSpellCheckerEnabled() &&
          dictionaryRequest(request)
        ),
    }),
  );
  main.protocol.handle(scheme, async (request) => {
    if (request.method === "GET" && pendingDocument(request.url))
      return takeDocument(request.url) ?? new Response(null, { status: 404 });
    const resource = assets.get(request.url);
    if (request.method !== "GET" || !resource) return new Response(null, { status: 404 });
    const file = await readFile(resource.path);
    const color = canvas?.() ?? "";
    const body =
      request.url === home && /^#[0-9a-f]{6}$/i.test(color)
        ? file.toString("utf8").replace("<head>", `<head><style>html{background:${color}}</style>`)
        : new Uint8Array(file);
    return new Response(body, {
      headers: {
        "Content-Type": resource.type,
        "Content-Security-Policy": csp,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
}
