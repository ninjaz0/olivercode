import { z } from "zod";

export const rectangle = z.object({
  x: z.int(),
  y: z.int(),
  width: z.int().positive(),
  height: z.int().positive(),
});
export const placement = rectangle.extend({ maximized: z.boolean().default(false) });
export type Placement = z.infer<typeof placement>;
export type Rect = z.infer<typeof rectangle>;
export const minimum = { width: 1120, height: 660 };
export const titleBar =
  process.platform === "darwin"
    ? { left: 80, right: 0, height: 48 }
    : { left: 0, right: 138, height: 48 };

export function fitWindow(saved: Placement | null, area: Rect) {
  const width = Math.max(minimum.width, Math.min(saved?.width ?? 1440, area.width));
  const height = Math.max(minimum.height, Math.min(saved?.height ?? 900, area.height));
  const x = saved?.x ?? area.x + Math.floor((area.width - width) / 2);
  const y = saved?.y ?? area.y + Math.floor((area.height - height) / 2);
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width,
    height,
  };
}

export function fitPreview(rect: Rect, width: number, height: number) {
  const x = Math.max(0, Math.round(rect.x));
  const y = Math.max(titleBar.height, Math.round(rect.y));
  const right = Math.min(width, Math.round(rect.x + rect.width));
  const bottom = Math.min(height, Math.round(rect.y + rect.height));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

export class QuitKeys {
  private timer?: ReturnType<typeof setTimeout>;
  private first?: number;
  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.first = undefined;
  }
  handle(
    input: Pick<
      Electron.Input,
      "type" | "key" | "control" | "meta" | "shift" | "alt" | "isAutoRepeat"
    >,
    mode: "once" | "hold" | "twice",
    quit: () => void,
    mac = process.platform === "darwin",
  ) {
    const modifier = mac ? input.meta : input.control;
    const chord = modifier && !input.shift && !input.alt && input.key.toLowerCase() === "q";
    if (!chord || input.type !== "keyDown") {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (input.type === "keyDown" && !["Meta", "Control"].includes(input.key))
        this.first = undefined;
      return chord;
    }
    if (input.isAutoRepeat) return true;
    if (mode === "hold") {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.reset();
        quit();
      }, 900);
    } else if (mode === "twice" && (this.first === undefined || Date.now() - this.first > 1000)) {
      this.first = Date.now();
    } else {
      this.reset();
      quit();
    }
    return true;
  }
}
