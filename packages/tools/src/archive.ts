import { lstat } from "node:fs/promises";
import { promisify } from "node:util";
import { crc32, inflateRaw } from "node:zlib";
import { ServiceError } from "@olivercode/contracts";
import { zipSync } from "fflate";
import {
  type Bundle,
  fromFolder,
  invalid,
  Limits,
  maxArchive,
  readRegular,
  tooLarge,
  unsafe,
} from "./bundle.ts";

const inflate = promisify(inflateRaw);

// A name-indexed unzip result has already lost duplicates and Unix link attributes.
// Read the classic ZIP directory first. Never allocate based on a claimed size alone.
async function unpack(data: Buffer) {
  let end = data.length - 22;
  const min = Math.max(0, end - 65535);
  while (
    end >= min &&
    (data.readUInt32LE(end) !== 0x06054b50 ||
      end + 22 + data.readUInt16LE(end + 20) !== data.length)
  )
    end--;
  if (end < min || data.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = data.readUInt16LE(end + 10);
  if (count > 256) throw tooLarge();
  const start = data.readUInt32LE(end + 16);
  if (count !== data.readUInt16LE(end + 8) || start + data.readUInt32LE(end + 12) !== end)
    throw invalid();
  const limits = new Limits();
  const entries = [];
  let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) throw invalid();
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const crc = data.readUInt32LE(offset + 16);
    const compressed = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const length = data.readUInt16LE(offset + 28);
    const extra = data.readUInt16LE(offset + 30);
    const comment = data.readUInt16LE(offset + 32);
    const attrs = data.readUInt32LE(offset + 38);
    const local = data.readUInt32LE(offset + 42);
    if (
      flags & ~0x80e ||
      (method !== 0 && method !== 8) ||
      data.readUInt16LE(offset + 34) !== 0 ||
      offset + 46 + length + extra + comment > end ||
      length > 800
    )
      throw invalid();
    const bytes = data.subarray(offset + 46, offset + 46 + length);
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const dir = name.endsWith("/");
    const path = (dir ? name.slice(0, -1) : name).normalize("NFC");
    const mode = attrs >>> 16;
    const kind = mode & 0o170000;
    if (
      (kind && kind !== (dir ? 0o040000 : 0o100000)) ||
      attrs & 0x400 ||
      (!dir && attrs & 0x10) ||
      (dir && size)
    )
      throw unsafe();
    limits.add(path, size, dir);
    if (
      local + 30 > start ||
      data.readUInt32LE(local) !== 0x04034b50 ||
      data.readUInt16LE(local + 6) !== flags ||
      data.readUInt16LE(local + 8) !== method ||
      data.readUInt16LE(local + 26) !== length ||
      !bytes.equals(data.subarray(local + 30, local + 30 + length))
    )
      throw invalid();
    if (
      !(flags & 8) &&
      (data.readUInt32LE(local + 14) !== crc ||
        data.readUInt32LE(local + 18) !== compressed ||
        data.readUInt32LE(local + 22) !== size)
    )
      throw invalid();
    const from = local + 30 + length + data.readUInt16LE(local + 28);
    const to = from + compressed;
    if (to > start || (method === 0 && compressed !== size)) throw invalid();
    entries.push({
      path,
      local,
      from,
      to,
      method,
      size,
      crc,
      dir,
      executable: Boolean(mode & 0o111),
    });
    offset += 46 + length + extra + comment;
  }
  if (offset !== end) throw invalid();
  const files: Bundle = new Map();
  const executables = new Set<string>();
  let last = 0;
  for (const entry of entries.sort((a, b) => a.local - b.local)) {
    if (entry.local < last) throw invalid();
    last = entry.to;
    const bytes = data.subarray(entry.from, entry.to);
    const file =
      entry.method === 0
        ? bytes
        : await inflate(bytes, { maxOutputLength: Math.max(1, entry.size) });
    if (file.length !== entry.size || crc32(file) !== entry.crc) throw invalid();
    if (entry.dir) continue;
    files.set(entry.path, file);
    if (entry.executable) executables.add(entry.path);
  }
  return { files, executables };
}

export async function inspectSource(source: string) {
  const st = await lstat(source);
  if (st.isDirectory()) {
    const executables = new Set<string>();
    return { files: await fromFolder(source, executables), executables };
  }
  if (!st.isFile()) throw unsafe();
  const data = await readRegular(source, maxArchive);
  try {
    return await unpack(data);
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw invalid();
  }
}

export function pack(files: Bundle) {
  // Storing without recompression keeps already compressed office documents inexpensive.
  return zipSync(Object.fromEntries(files), { level: 0 });
}
