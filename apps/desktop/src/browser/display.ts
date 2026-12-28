import type { BrowserDisplay } from "@olivercode/contracts";
import type { WebContents, WebContentsView } from "electron";
import type { Rect } from "../window-state.ts";

// Bounds may arrive in separate frames while adjacent columns resize.
export function clip(rect: Rect, other: Rect) {
  const { x, y, width, height } = rect;
  const right = x + width,
    bottom = y + height,
    endX = other.x + other.width,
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

// Both shell bounds and device emulation use DIPs. Never multiply them by the
// display's scale factor. Chromium's normal zoom is shared across an origin.
export function geometry(rect: Rect, display: BrowserDisplay) {
  const { size, zoom } = display;
  const width = size === "pc" ? rect.width : display.width,
    height = size === "pc" ? rect.height : display.height;
  const fit = Math.min(1, rect.width / width, rect.height / height);
  const w = Math.max(1, Math.floor(width * fit)),
    h = Math.max(1, Math.floor(height * fit));
  const bounds = {
    x: rect.x + Math.floor((rect.width - w) / 2),
    y: rect.y + Math.floor((rect.height - h) / 2),
    width: w,
    height: h,
  };
  return {
    bounds,
    viewSize: { width: Math.round(width / zoom), height: Math.round(height / zoom) },
    scale: fit * zoom,
  };
}

export function place(view: WebContentsView, rect: Rect, display: BrowserDisplay, legacy: boolean) {
  const { bounds, viewSize, scale } = geometry(rect, display);
  view.setBounds(bounds);
  const wc = view.webContents;
  if (legacy) wc.setZoomFactor(display.zoom);
  // A new WebContentsView has no RenderWidgetHost until navigation commits.
  else if (wc.getURL())
    wc.enableDeviceEmulation({
      screenPosition: "desktop",
      screenSize: viewSize,
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize,
      scale,
    });
}

// A user-requested media override is scoped to this visible view. Never expose
// the debugger, its transport or arbitrary commands to either client.
export function appearance(wc: WebContents) {
  let attached = false;
  let current = "system";
  function release() {
    if (attached && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    attached = false;
    current = "system";
  }
  return (value: BrowserDisplay["appearance"]) => {
    if (wc.isDestroyed() || value === current) return;
    current = value;
    try {
      if (value === "system") {
        release();
        return;
      }
      if (!attached) {
        wc.debugger.attach();
        attached = true;
      }
      void wc.debugger
        .sendCommand("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value }],
        })
        .catch(() => {
          if (current === value) release();
        });
    } catch {
      release();
    }
  };
}
