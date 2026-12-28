import { createCapture } from "@olivercode/capture";
import { type CaptureSettings, ServiceError } from "@olivercode/contracts";
import { type BrowserWindow, desktopCapturer, systemPreferences } from "electron";
import { home } from "./pages.ts";

export function windowCapture(
  win: BrowserWindow,
  preferences: () => CaptureSettings,
  ready: () => boolean,
) {
  const main = win.webContents;
  const wayland =
    process.platform === "linux" &&
    (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY);
  const capture = createCapture({
    preferences,
    available: () =>
      ready() &&
      !win.isDestroyed() &&
      win.isVisible() &&
      !win.isMinimized() &&
      main.getURL() === home,
    async windows() {
      const denied = () =>
        process.platform === "darwin" &&
        ["denied", "restricted"].includes(systemPreferences.getMediaAccessStatus("screen"));
      if (denied()) throw new ServiceError("capture_permission");
      // A first-time refusal can produce an empty list or reject the request.
      const windows = await desktopCapturer
        .getSources({
          types: ["window"],
          thumbnailSize: { width: 0, height: 0 },
        })
        .catch((e: unknown) => {
          if (denied()) throw new ServiceError("capture_permission");
          throw e;
        });
      if (denied()) throw new ServiceError("capture_permission");
      return windows;
    },
    // PipeWire opens the desktop's own chooser and returns its single selected source.
    portal: wayland
      ? async () => {
          const sources = await desktopCapturer.getSources({
            types: ["window"],
            thumbnailSize: { width: 2560, height: 1600 },
          });
          if (!sources.length) return;
          const image = sources[0]?.thumbnail;
          if (sources.length !== 1 || !image || image.isEmpty())
            throw new ServiceError("capture_portal");
          const data = image.toPNG();
          if (data.length > 10 * 1024 * 1024) throw new ServiceError("capture_large");
          return data.toString("base64");
        }
      : undefined,
  });
  main.session.setDisplayMediaRequestHandler((request, answer) => {
    const video =
      request.userGesture &&
      request.videoRequested &&
      !request.audioRequested &&
      !main.isDestroyed() &&
      request.frame === main.mainFrame &&
      win.isFocused() &&
      capture.take();
    answer(video ? { video } : {});
  });
  win.on("hide", capture.reset);
  win.on("minimize", capture.reset);
  win.on("close", capture.reset);
  main.on("did-start-navigation", capture.reset);
  main.on("render-process-gone", capture.reset);
  main.on("destroyed", capture.reset);
  return capture;
}
