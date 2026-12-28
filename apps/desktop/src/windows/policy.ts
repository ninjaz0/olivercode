import type { BrowserWindow } from "electron";

// Count reservations as windows even while the memory prompt is open.
export const full = (owned: number, opening: number) => 1 + owned + opening >= 4;
export const warn = (warnings?: readonly string[]) => !warnings || warnings.includes("memory");
export function watching(
  w?: Pick<BrowserWindow, "isDestroyed" | "isFocused" | "isVisible" | "isMinimized">,
) {
  return !!w && !w.isDestroyed() && w.isFocused() && w.isVisible() && !w.isMinimized();
}
