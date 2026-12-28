const MiB = 1024 * 1024;
export function limit(ok: unknown): asserts ok {
  if (!ok) throw new Error("limit");
}
function valid(ok: unknown): asserts ok {
  if (!ok) throw new Error("invalid");
}
export type Member = {
  id: number;
  name: string;
  size: number;
  dir: boolean;
  blocked: boolean;
  duplicate: boolean;
};
const checks = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1;
  return i;
});
function crc32(data: Uint8Array) {
  let checksum = -1;
  for (const byte of data) checksum = (checksum >>> 8) ^ (checks[(checksum ^ byte) & 255] ?? 0);
  return ~checksum >>> 0;
}

export function safeMember(name: string) {
  const parts = name.replace(/\/$/, "").split("/");
  return (
    name.length <= 1024 &&
    parts.length <= 16 &&
    parts.every(
      (part) =>
        !!part &&
        !/[. ]$|[\\:<>|?*"]|\p{Cc}|\p{Bidi_Control}/u.test(part) &&
        !/^(con|prn|aux|nul|lpt\d|com\d)(\.|$)/i.test(part),
    )
  );
}
export async function archive(file: Blob) {
  limit(file.size <= 64 * MiB);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const header = new DataView(buffer);
  const u16 = (i: number) => header.getUint16(i, true);
  const u32 = (i: number) => header.getUint32(i, true);
  let end = file.size - 22;
  while (
    end >= 0 &&
    file.size - end <= 65557 &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== file.size)
  )
    end--;
  valid(end >= 0 && file.size - end <= 65557 && !u32(end + 4) && u16(end + 8) === u16(end + 10));
  const count = u16(end + 10),
    central = u32(end + 16);
  limit(count <= 6000 && u32(end + 12) <= 8 * MiB);
  valid(central + u32(end + 12) === end);
  const entries: Member[] = [];
  const offsets: number[] = [];
  const names = new Map<string, Member>();
  let cursor = central;
  for (let id = 0; id < count; id++) {
    valid(u32(cursor) === 0x02014b50 && !u16(cursor + 34));
    const n = u16(cursor + 28),
      flags = u16(cursor + 8),
      mode = (u32(cursor + 38) >>> 16) & 0xf000;
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + n);
    let name: string;
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
    } catch {
      name = new TextDecoder(flags & 2048 ? "utf-8" : "gb18030").decode(nameBytes);
    }
    const dir = name.endsWith("/");
    const blocked =
      !safeMember(name) || name.includes("\ufffd") || !!(mode && mode !== (dir ? 0x4000 : 0x8000));
    const entry = { id, name, size: u32(cursor + 24), dir, blocked, duplicate: false };
    const key = name.normalize().toLowerCase();
    const prev = names.get(key);
    if (prev) prev.duplicate = entry.duplicate = true;
    else names.set(key, entry);
    entries.push(entry);
    offsets.push(cursor);
    cursor += 46 + n + u16(cursor + 30) + u16(cursor + 32);
    valid(cursor <= end);
  }
  valid(cursor === end);
  let budget = 112 * MiB;
  async function read(id: number, max = 8 * MiB) {
    const entry = entries[id],
      meta = offsets[id];
    valid(entry && meta !== undefined && !entry.dir && !entry.blocked);
    const { size } = entry;
    const at = u32(meta + 42),
      compressed = u32(meta + 20),
      method = u16(meta + 10),
      flags = u16(meta + 8);
    if (flags & 0x41) throw new Error("protected");
    if (method !== 0 && method !== 8) throw new Error("unsupported");
    limit(size <= max && size <= budget && size <= Math.max(1, compressed) * 180);
    valid(u32(at) === 0x04034b50 && u16(at + 6) === flags && u16(at + 8) === method);
    const n = u16(at + 26),
      start = at + 30 + n + u16(at + 28);
    valid(
      start + compressed <= central &&
        n === u16(meta + 28) &&
        bytes.subarray(at + 30, at + 30 + n).every((b, i) => b === bytes[meta + 46 + i]),
    );
    // Reserve before inflating and check each real output chunk, even if the header lied.
    budget -= size;
    const data = new Uint8Array(size);
    if (method === 0) {
      valid(compressed === size);
      data.set(bytes.subarray(start, start + size));
    } else {
      const reader = file
        .slice(start, start + compressed)
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"))
        .getReader();
      let offset = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          limit(offset + next.value.byteLength <= size);
          data.set(next.value, offset);
          offset += next.value.byteLength;
        }
        valid(offset === size);
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    valid(crc32(data) === u32(meta + 16));
    return data;
  }
  function named(name: string) {
    const entry = names.get(name.normalize().toLowerCase());
    if (entry?.duplicate || entry?.blocked || entry?.dir) throw new Error("invalid");
    return entry;
  }
  async function part(name: string, max?: number) {
    const entry = named(name);
    valid(entry);
    return read(entry.id, max);
  }
  return { entries, read, named, part };
}
export type Archive = Awaited<ReturnType<typeof archive>>;
