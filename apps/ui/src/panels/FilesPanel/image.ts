function dimensions(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (offset: number, n: number) =>
    String.fromCharCode(...data.subarray(offset, offset + n));
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i);
  if (u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a) return [u32(16), u32(20)];
  if (/^GIF8[79]a$/.test(tag(0, 6))) return [u16(6), u16(8)];
  if (tag(0, 2) === "BM")
    return view.getUint32(14, true) === 12
      ? [u16(18), u16(20)]
      : [view.getInt32(18, true), Math.abs(view.getInt32(22, true))];
  if (tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP") {
    switch (tag(12, 4)) {
      case "VP8 ":
        return [u16(26) & 16383, u16(28) & 16383];
      case "VP8L":
        return [1 + (u16(21) & 16383), 1 + ((view.getUint32(21, true) >>> 14) & 16383)];
      case "VP8X":
        return [
          1 + (view.getUint32(24, true) & 0xffffff),
          1 + (view.getUint32(27, true) & 0xffffff),
        ];
    }
  }
  if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 8 < data.length; ) {
      if (data[i++] !== 255) break;
      while (data[i] === 255) i++;
      const marker = data[i++];
      if (!marker || marker === 218 || marker === 217) break;
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker))
        return [view.getUint16(i + 5), view.getUint16(i + 3)];
      i += Math.max(2, view.getUint16(i));
    }
  }
  if (tag(4, 4) === "ftyp" && /^avi[fs]$/.test(tag(8, 4))) {
    let result: number[] | undefined;
    for (let i = 12; i + 16 <= data.length; i++)
      if (u32(i) === 0x69737065) {
        const w = u32(i + 8),
          h = u32(i + 12);
        check(w, h);
        result = [w, h];
      }
    if (result) return result;
  }
  throw new Error("unsupported");
}
function check(w = 0, h = 0) {
  if (w < 1 || h < 1 || w > 32768 || h > 32768 || w * h > 48000000) throw new Error("limit");
}
export async function raster(file: Blob, edge = 3072) {
  if (file.size > 32 * 1024 * 1024) throw new Error("limit");
  const head = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
  const tiff = (head[0] === 73 || head[0] === 77) && head[1] === head[0];
  if (!tiff) check(...dimensions(head));
  const bitmap = tiff
    ? await (await import("./tiff.ts")).tiffBitmap(file)
    : await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width, height } = bitmap;
    check(width, height);
    const ratio = Math.min(1, edge / Math.max(width, height));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(width * ratio)),
      Math.max(1, Math.round(height * ratio)),
    );
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("unsupported");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { width, height, blob: await canvas.convertToBlob() };
  } finally {
    bitmap.close();
  }
}
export type Raster = Awaited<ReturnType<typeof raster>>;
