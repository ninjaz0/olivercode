import { limit } from "./archive.ts";

function supported(condition: unknown): asserts condition {
  if (!condition) throw new Error("unsupported");
}
// Decode into the exact size computed from geometry. Never grow output to fit a run.
function unpack(raw: Uint8Array, expected: number, compression: number) {
  limit(expected <= Math.max(1, raw.length) * 180);
  if (compression === 1) {
    supported(raw.length === expected);
    return raw;
  }
  supported(compression === 32773);
  const result = new Uint8Array(expected);
  let out = 0;
  for (let i = 0; i < raw.length; ) {
    const code = raw[i++] ?? 128;
    if (code === 128) continue;
    const n = code < 128 ? code + 1 : 257 - code;
    limit(out + n <= expected);
    if (code < 128) {
      supported(i + n <= raw.length);
      result.set(raw.subarray(i, i + n), out);
      i += n;
    } else {
      const sample = raw[i++];
      supported(sample !== undefined);
      result.fill(sample, out, out + n);
    }
    out += n;
  }
  supported(out === expected);
  return result;
}

// Baseline TIFF, first IFD only. No recursion into thumbnails, EXIF or further images.
export function tiff(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = data.getUint16(0) === 0x4949;
  const word = (i: number) => data.getUint16(i, little);
  const long = (i: number) => data.getUint32(i, little);
  supported((little || word(0) === 0x4d4d) && word(2) === 42);
  const directory = long(4),
    n = word(directory);
  limit(n <= 256 && directory + 2 + 12 * n + 4 <= bytes.length);
  const map = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const start = directory + 2 + i * 12;
    const tag = word(start);
    supported(!map.has(tag));
    map.set(tag, start);
  }
  function fields(tag: number) {
    const start = map.get(tag);
    if (!start) return [];
    const type = word(start + 2),
      count = long(start + 4);
    supported(type === 3 || type === 4);
    limit(count > 0 && count <= 4096);
    const stride = type === 3 ? 2 : 4;
    const at = count * stride > 4 ? long(start + 8) : start + 8;
    limit(at + count * stride <= bytes.length);
    return Array.from({ length: count }, (_, i) => (type === 3 ? word : long)(at + i * stride));
  }
  const field = (tag: number, fallback = 1) => fields(tag)[0] ?? fallback;
  const w = field(256, 0),
    h = field(257, 0),
    mode = field(262, 0);
  const samples = field(277),
    bits = fields(258),
    depth = bits[0] ?? 1;
  const rows = field(278, h),
    orientation = field(274),
    compression = field(259);
  limit(w > 0 && h > 0 && w <= 32768 && h <= 32768 && w * h <= 12000000);
  supported(
    field(284) === 1 &&
      field(317) === 1 &&
      field(266) === 1 &&
      orientation >= 1 &&
      orientation <= 8,
  );
  supported(
    bits.every((n) => n === depth) &&
      ((mode === 2 && samples === 3 && depth === 8) ||
        ((mode === 0 || mode === 1) && samples === 1 && (depth === 1 || depth === 8))),
  );
  const starts = fields(273),
    sizes = fields(279);
  supported(rows > 0 && starts.length === Math.ceil(h / rows) && starts.length === sizes.length);
  const width = orientation > 4 ? h : w,
    height = orientation > 4 ? w : h;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const stride = Math.ceil((w * samples * depth) / 8);
  let budget = bytes.length;
  for (const [i, at] of starts.entries()) {
    const size = sizes[i] ?? 0,
      count = Math.min(rows, h - i * rows);
    limit(size > 0 && size <= budget && at + size <= bytes.length);
    budget -= size;
    const raw = unpack(bytes.subarray(at, at + size), count * stride, compression);
    for (let line = 0; line < count; line++) {
      const y = i * rows + line;
      for (let x = 0; x < w; x++) {
        const u =
          orientation === 2 || orientation === 3 || orientation === 7 || orientation === 8
            ? w - 1 - x
            : x;
        const v =
          orientation === 3 || orientation === 4 || orientation === 6 || orientation === 7
            ? h - 1 - y
            : y;
        const offset = (orientation > 4 ? u * width + v : v * width + u) * 4;
        const index = line * stride + (depth === 1 ? x >> 3 : x * samples);
        const value = raw[index] ?? 0;
        const gray = depth === 1 ? ((value >> (7 - (x % 8))) & 1) * 255 : value;
        pixels[offset] = mode === 0 ? 255 - gray : gray;
        pixels[offset + 1] = samples === 3 ? (raw[index + 1] ?? 0) : (pixels[offset] ?? 0);
        pixels[offset + 2] = samples === 3 ? (raw[index + 2] ?? 0) : (pixels[offset] ?? 0);
        pixels[offset + 3] = 255;
      }
    }
  }
  return { pixels, width, height };
}
export async function tiffBitmap(file: Blob) {
  const { pixels, width, height } = tiff(new Uint8Array(await file.arrayBuffer()));
  return createImageBitmap(new ImageData(pixels, width, height));
}
