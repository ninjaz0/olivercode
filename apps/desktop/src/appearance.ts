import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { palette, preset } from "@olivercode/appearance";
import { AppearanceAsset, type AppSettings, assetId } from "@olivercode/contracts";
import { atomic } from "./storage.ts";

const execute = promisify(execFile);
// Electron has no cross-platform API for a key already held before the window
// exists. Only check Shift, only on launches with custom styling enabled.
async function shiftHeld() {
  const options = { timeout: 1600, windowsHide: true, maxBuffer: 256 };
  try {
    if (process.platform === "darwin") {
      const { stdout } = await execute(
        "/usr/bin/osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          'ObjC.import("AppKit"); String(($.NSEvent.modifierFlags & (1 << 17)) !== 0)',
        ],
        options,
      );
      return stdout.trim() === "true";
    }
    if (process.platform === "win32") {
      const shell = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      const { stdout } = await execute(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; [int]([System.Windows.Forms.Control]::ModifierKeys -band [System.Windows.Forms.Keys]::Shift)",
        ],
        options,
      );
      return stdout.trim() === "65536";
    }
  } catch {
    /* The tray and the recovery accelerator work without the OS probe. */
  }
  return false;
}

export async function prepareAppearance(dir: string, held = shiftHeld) {
  const marker = join(dir, "appearance-starting");
  const path = join(dir, "settings.json");
  let settings: Record<string, unknown> | undefined;
  try {
    settings = JSON.parse(await readFile(path, "utf8"));
  } catch {
    /* createSettings owns recovery of an unreadable settings file. */
  }
  let pending = false,
    disabled = false;
  async function healthy() {
    if (!pending) return;
    await rm(marker, { force: true });
    pending = false;
  }
  if (settings?.cssEnabled === true) {
    const failures = await readFile(marker, "utf8").catch(() => "0");
    const advanced =
      settings.appearance &&
      typeof settings.appearance === "object" &&
      "styleMode" in settings.appearance &&
      settings.appearance.styleMode === "advanced";
    if (failures === "2" || (advanced && failures === "1") || (await held())) {
      disabled = true;
      await atomic(path, JSON.stringify({ ...settings, cssEnabled: false }, null, 2));
      await rm(marker, { force: true });
    } else {
      await atomic(marker, failures === "1" ? "2" : "1");
      pending = true;
    }
  } else await rm(marker, { force: true }).catch(() => {});
  return { healthy, disabled };
}

export async function windowColors(
  settings: AppSettings,
  systemDark: boolean,
  read: (id: string) => Promise<unknown>,
) {
  const mode = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const options = settings.appearance;
  const id = options?.[mode] ?? "default";
  if (assetId.safeParse(id).success) {
    const asset = AppearanceAsset.safeParse(await read(id).catch(() => null)).data;
    if (asset?.kind === "theme" && asset.value.mode === mode) return palette(asset.value, options);
    return palette(preset("default", mode), options, "default");
  }
  return palette(preset(id, mode), options, id);
}
