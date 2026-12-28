import { type NativeImage, nativeImage, type WebContents } from "electron";
import { z } from "zod";
import { isolatedRead } from "./inspect.ts";

const dimension = z.number().positive();
const shape = z.object({
  key: z.string().max(64).optional(),
  width: dimension,
  height: dimension,
  scrollX: z.number().default(0),
  scrollY: z.number().default(0),
  boxes: z
    .array(z.object({ x: z.number(), y: z.number(), width: dimension, height: dimension }))
    .max(500),
});
export type Masks = z.infer<typeof shape>;
export async function masks(wc: WebContents) {
  return shape.parse(await isolatedRead(wc, { kind: "guard" }));
}
// A native hidden view has no macOS backing surface. Ask its existing
// isolated DevTools session for just the emulated viewport.
export async function backgroundImage(wc: WebContents, { width, height, scrollX, scrollY }: Masks) {
  const { data } = await wc.debugger.sendCommand("Page.captureScreenshot", {
    format: "jpeg",
    quality: 75,
    fromSurface: true,
    captureBeyondViewport: true,
    clip: { x: scrollX, y: scrollY, width, height, scale: Math.min(1, 1024 / width, 900 / height) },
  });
  return nativeImage.createFromBuffer(Buffer.from(data, "base64"));
}
// Paint in the captured bitmap, never by inserting nodes into the website.
export function mask(image: NativeImage, ...states: Masks[]) {
  if (!states.some((s) => s.boxes.length)) return image;
  const scale = image.getScaleFactors()[0] ?? 1;
  const bytes = image.toBitmap({ scaleFactor: scale });
  const size = image.getSize();
  const width = Math.round(size.width * scale),
    height = Math.round(size.height * scale);
  if (bytes.length !== width * height * 4) throw new Error("invalid_bitmap");
  for (const state of states) {
    const sx = width / state.width,
      sy = height / state.height;
    for (const box of state.boxes) {
      const left = Math.max(0, Math.floor((box.x - 3) * sx)),
        right = Math.min(width, Math.ceil((box.x + box.width + 3) * sx));
      const top = Math.max(0, Math.floor((box.y - 3) * sy)),
        bottom = Math.min(height, Math.ceil((box.y + box.height + 3) * sy));
      for (let y = top; y < bottom; y++)
        bytes.fill(Buffer.from([46, 46, 46, 255]), (y * width + left) * 4, (y * width + right) * 4);
    }
  }
  return nativeImage.createFromBitmap(bytes, { width, height, scaleFactor: 1 });
}
