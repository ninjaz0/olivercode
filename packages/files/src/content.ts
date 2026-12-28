import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { type FileContent, ServiceError, type TextEncoding } from "@olivercode/contracts";
import iconv from "iconv-lite";

export const maxEditable = 16 * 1024 * 1024;
export const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type Document = Extract<FileContent, { kind: "text" }>;

const marks = {
  utf8: Buffer.alloc(0),
  utf8bom: Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff]),
  gb18030: Buffer.alloc(0),
};
const codec = (encoding: TextEncoding) => (encoding === "utf8bom" ? "utf8" : encoding);
function detect(bytes: Buffer, truncated: boolean): TextEncoding {
  for (const encoding of ["utf8bom", "utf16le", "utf16be"] as const) {
    const mark = marks[encoding];
    if (bytes.subarray(0, mark.length).equals(mark)) return encoding;
  }
  // Without a BOM, only infer UTF-16 when ASCII bytes show a clear alternating pattern.
  const sample = Math.min(4096, bytes.length);
  let even = 0,
    odd = 0;
  for (let i = 0; i + 1 < sample; i += 2) {
    if (bytes[i] === 0) even++;
    if (bytes[i + 1] === 0) odd++;
  }
  if (even >= 2 && even > odd * 4 && even * 8 >= sample) return "utf16be";
  if (odd >= 2 && odd > even * 4 && odd * 8 >= sample) return "utf16le";
  for (let n = 0; n <= (truncated ? 3 : 0); n++)
    if (isUtf8(bytes.subarray(0, bytes.length - n))) return "utf8";
  return "gb18030";
}

function picture(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
}

export function content(bytes: Buffer, size: number): Exclude<FileContent, { kind: "missing" }> {
  const truncated = bytes.length < size;
  const hash = truncated ? `preview-${size}-${digest(bytes)}` : digest(bytes);
  const mimeType = picture(bytes);
  if (mimeType)
    return {
      kind: "binary",
      size,
      hash,
      mimeType,
      ...(!truncated && size <= 4 * 1024 * 1024 && { data: bytes.toString("base64") }),
    };
  // A preview may end in a partial code point.
  const encoding = detect(bytes, truncated);
  const mark = marks[encoding];
  const body = bytes.subarray(bytes.subarray(0, mark.length).equals(mark) ? mark.length : 0);
  const decoder = iconv.getDecoder(codec(encoding), { stripBOM: false });
  const text = decoder.write(body) + (truncated ? "" : (decoder.end() ?? ""));
  if (
    text.isWellFormed() &&
    !text.includes("\0") &&
    !Array.from(text.slice(0, 4096)).some((c) => c.charCodeAt(0) < 32 && !"\t\n\r\f".includes(c)) &&
    (truncated || iconv.encode(text, codec(encoding)).equals(body))
  ) {
    const eol = text.match(/\r?\n/)?.[0] === "\r\n" ? "crlf" : "lf";
    return { kind: "text", text, encoding, eol, size, hash, truncated };
  }
  return { kind: "binary", size, hash, mimeType: "application/octet-stream" };
}

export function bom(bytes: Buffer, encoding: TextEncoding) {
  const mark = marks[encoding];
  return bytes.subarray(0, mark.length).equals(mark) ? mark : Buffer.alloc(0);
}

export function encode(text: string, original: Document, bytes: Buffer) {
  if (original.truncated) throw new ServiceError("too_large");
  if (!text.isWellFormed() || text.includes("\0")) throw new ServiceError("unencodable");
  const { encoding, eol } = original;
  // A textarea normalizes line breaks. Preserve existing mixed endings by line number.
  const endings = original.text.matchAll(/\r\n|\r|\n/g);
  const normal = eol === "crlf" ? "\r\n" : "\n";
  const source = text.replace(/\r\n|\r|\n/g, () => endings.next().value?.[0] ?? normal);
  if (source === original.text) return bytes;
  const data = iconv.encode(source, codec(encoding));
  if (iconv.decode(data, codec(encoding), { stripBOM: false }) !== source)
    throw new ServiceError("unencodable");
  const mark = marks[encoding];
  const result =
    mark.length && bytes.subarray(0, mark.length).equals(mark) ? Buffer.concat([mark, data]) : data;
  if (result.length > maxEditable) throw new ServiceError("too_large");
  return result;
}
