import { serve } from "../../render/session.ts";
import { limit } from "./archive.ts";

export type Sample = { file: Blob; ink: string; sample: string };
serve(async ({ file, ink, sample }: Sample) => {
  const data = await file.arrayBuffer();
  const header = new DataView(data);
  const magic = header.getUint32(0);
  if (![0x00010000, 0x4f54544f, 0x774f4646, 0x774f4632].includes(magic))
    throw new Error("unsupported");
  if (magic === 0x774f4646 || magic === 0x774f4632) limit(header.getUint32(16) <= 32 * 1024 * 1024);
  const face = await new FontFace("Specimen", data).load();
  // The temporary face is scoped to this worker. The application gets pixels only.
  const { fonts } = self as unknown as { fonts: FontFaceSet };
  fonts.add(face);
  try {
    const canvas = new OffscreenCanvas(1200, 930);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("unsupported");
    ctx.fillStyle = ink;
    let y = 0;
    for (const px of [132, 94, 64, 44]) {
      ctx.font = `${String(px)}px Specimen, sans-serif`;
      y += px + 30;
      ctx.fillText(sample.slice(0, 80), 30, y, 1140);
    }
    ctx.font = "62px Specimen, sans-serif";
    ctx.fillText("ABCDEFGHIJKLMNOPQRSTUVWXYZ", 30, 650, 1140);
    ctx.fillText("abcdefghijklmnopqrstuvwxyz", 30, 750, 1140);
    ctx.fillText("0123456789   . , ! ? @ # % &", 30, 850, 1140);
    return canvas.convertToBlob();
  } finally {
    fonts.delete(face);
  }
});
