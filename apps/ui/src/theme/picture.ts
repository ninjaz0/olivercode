import { base64 } from "./assets.ts";

const invalid = (): never => {
  throw new Error("invalid_picture");
};
export function imageSize(data: ArrayBuffer) {
  const bytes = new DataView(data);
  const magic = bytes.getUint32(0);
  function bounded(width: number, height: number) {
    if (width <= 0 || height <= 0 || width > 12000 || height > 12000 || width * height > 24000000)
      invalid();
    return { width, height };
  }
  if (
    magic === 0x89504e47 &&
    bytes.getUint32(4) === 0x0d0a1a0a &&
    bytes.getUint32(12) === 0x49484452
  ) {
    return bounded(bytes.getUint32(16), bytes.getUint32(20));
  }
  if (magic === 0x52494646 && bytes.getUint32(8) === 0x57454250) {
    const chunk = bytes.getUint32(12);
    if (chunk === 0x56503858) {
      if (bytes.getUint8(20) & 2) invalid();
      return bounded(1 + (bytes.getUint32(23, true) >>> 8), 1 + (bytes.getUint32(26, true) >>> 8));
    }
    if (chunk === 0x5650384c && bytes.getUint8(20) === 47) {
      const dims = bytes.getUint32(21, true);
      return bounded(1 + (dims & 16383), 1 + ((dims >>> 14) & 16383));
    }
    if (chunk === 0x56503820)
      return bounded(bytes.getUint16(26, true) & 16383, bytes.getUint16(28, true) & 16383);
  }
  if (bytes.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 8 < data.byteLength && bytes.getUint8(i) === 255) {
      while (bytes.getUint8(i) === 255) i++;
      const marker = bytes.getUint8(i++);
      if ([0xc0, 0xc1, 0xc2].includes(marker))
        return bounded(bytes.getUint16(i + 5), bytes.getUint16(i + 3));
      const length = bytes.getUint16(i);
      if (length < 2 || marker === 0xda) invalid();
      i += length;
    }
  }
  return invalid();
}
export async function picture(file: File) {
  if (file.size > 16 * 1024 * 1024 || file.size < 24) invalid();
  imageSize(await file.arrayBuffer());
  const image = await createImageBitmap(file);
  try {
    const { width, height } = image;
    if (width * height > 24000000) invalid();
    const scale = Math.min(1, 2560 / width, 1600 / height);
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    );
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return invalid();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    if (jpeg.type !== "image/jpeg" || jpeg.size > 3 * 1024 * 1024) invalid();
    return base64(new Uint8Array(await jpeg.arrayBuffer()));
  } finally {
    image.close();
  }
}
