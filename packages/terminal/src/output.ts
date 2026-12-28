// Project terminals accept only complete display instructions. Sign-in adds
// cursor position queries and explicit web links, never host commands.
const display =
  /^(?:[\d;:]*[ABCDEFGHJKLMPSTXZ`adefghilmrsu@]|\?(?:1|7|12|25|47|1047|1048|1049|2004)[hl])$/;
const control = /[\p{Cc}\p{Bidi_Control}]/gu;

const closeLink = "\x1b]8;;\x1b\\";
function loginLink(body: string) {
  if (!body.startsWith("8;")) return "";
  const separator = body.indexOf(";", 2);
  if (separator < 0) return "";
  const target = body.slice(separator + 1);
  if (!/^https?:\/\//i.test(target) || /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(target))
    return closeLink;
  const url = URL.parse(target);
  if (!url?.hostname || url.username || url.password) return closeLink;
  // Drop caller-supplied OSC parameters (including link identities).
  return `\x1b]8;;${url.href}\x1b\\`;
}

export class OutputFilter {
  private partial = "";
  private readonly login: boolean;
  private cursorAnswered = false;
  private body?: string;
  constructor(login = false) {
    this.login = login;
  }
  // ConPTY may ask before the CLI starts. Do not also ask xterm to answer.
  answeredStartupCursor() {
    this.cursorAnswered = true;
  }
  private state: "text" | "escape" | "csi" | "string" | "end" | "charset" = "text";
  private params = "";
  private osc = false;
  clear() {
    this.partial = "";
    this.body = undefined;
    this.params = "";
    this.state = "text";
    this.cursorAnswered = false;
  }
  push(data: string) {
    data = this.partial + data;
    const tail = data.charCodeAt(data.length - 1);
    this.partial = tail >= 0xd800 && tail <= 0xdbff ? data.slice(-1) : "";
    if (this.partial) data = data.slice(0, -1);
    let result = "";
    let start = 0;
    while (start < data.length) {
      if (this.state === "text") {
        control.lastIndex = start;
        const next = control.exec(data);
        if (!next) return result + data.slice(start);
        result += data.slice(start, next.index);
        start = next.index;
      }
      const char = data.charAt(start++);
      if (this.state === "string" || this.state === "end") {
        if (
          char === "\x9c" ||
          (char === "\x07" && this.osc) ||
          (this.state === "end" && char === "\\")
        ) {
          if (this.body !== undefined) result += loginLink(this.body);
          this.body = undefined;
          this.state = "text";
        } else {
          if (this.body !== undefined) {
            if (this.state === "end" || this.body.length >= 8192) this.body = undefined;
            else if (char !== "\x1b") this.body += char;
          }
          this.state = char === "\x1b" ? "end" : "string";
        }
        continue;
      }
      if (char === "\x1b") {
        this.state = "escape";
        continue;
      }
      const esc = this.state === "escape";
      if (char === "\x9b" || (esc && char === "[")) {
        this.state = "csi";
        this.params = "";
        continue;
      }
      if ("\x90\x98\x9d\x9e\x9f".includes(char) || (esc && "]PX^_".includes(char))) {
        this.state = "string";
        this.osc = char === "]" || char === "\x9d";
        this.body = this.login && this.osc ? "" : undefined;
        continue;
      }
      if (esc) {
        this.state = "()*+-./#%".includes(char) ? "charset" : "text";
        if ("78DEM".includes(char)) result += `\x1b${char}`;
      } else if (this.state === "charset") this.state = "text";
      else if (this.state === "csi") {
        if (char >= "@" && char <= "~") {
          const sequence = this.params + char;
          // Cursor, insert and scroll counts must not generate millions of
          // grid operations from a single short command. Keep SGR colors intact.
          if (display.test(sequence) && (char === "m" || !/\d{5}/.test(this.params)))
            result += `\x1b[${sequence}`;
          else if (this.login && (sequence === "6n" || sequence === "?6n")) {
            if (!this.cursorAnswered) result += `\x1b[${sequence}`;
            this.cursorAnswered = false;
          }
          this.state = "text";
        } else if (this.params.length < 128 && char >= " " && char <= "?") this.params += char;
        else this.state = "text";
      } else if ("\r\n\t\b".includes(char)) result += char;
    }
    return result;
  }
}

const maxBytes = 8 * 1024 * 1024;
const maxLines = 5000;
function countLF(data: Buffer) {
  let total = 0;
  for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, i + 1)) total++;
  return total;
}
// Bound the retained buffers even when the shell prints a single very long line.
export class Replay {
  private chunks: { bytes: Buffer; lines: number }[] = [];
  private head = 0;
  private bytes = 0;
  private lines = 0;
  private tail = "";
  seq = 0;
  private liveOnly = false;
  private total = 0;
  // End offsets survive chunk coalescing. Never serve part of a trimmed event.
  private offsets = new Float64Array(4096);
  // Login windows retain only the prefix before the first subscriber sync.
  // Keep the sequence increasing so subsequent live events are ordered.
  forget() {
    this.liveOnly = true;
    for (const chunk of this.chunks) chunk.bytes.fill(0);
    this.chunks = [];
    this.head = this.bytes = this.lines = 0;
    this.tail = "";
  }
  append(data: string) {
    if (!data) return;
    this.seq++;
    if (this.liveOnly) return;
    const bytes = Buffer.from(data);
    const lines = countLF(bytes);
    this.total += bytes.length;
    this.offsets[this.seq % this.offsets.length] = this.total;
    this.bytes += bytes.length;
    this.lines += lines;
    this.tail = data.slice(-1);
    const last = this.chunks.at(-1);
    if (last && last.bytes.length + bytes.length <= 1024) {
      last.bytes = Buffer.concat([last.bytes, bytes]);
      last.lines += lines;
    } else this.chunks.push({ bytes, lines });
    const limit = maxLines - (this.tail === "\n" ? 0 : 1);
    while (this.bytes > maxBytes || this.lines > limit) {
      const chunk = this.chunks[this.head];
      if (!chunk) break;
      if (
        this.bytes - chunk.bytes.length >= maxBytes ||
        (this.lines - chunk.lines >= limit && this.lines > limit)
      ) {
        this.bytes -= chunk.bytes.length;
        this.lines -= chunk.lines;
        chunk.bytes = Buffer.alloc(0);
        this.head++;
        continue;
      }
      let offset = 0;
      for (let n = this.lines - limit; n > 0; n--) offset = chunk.bytes.indexOf(10, offset) + 1;
      offset = Math.max(offset, this.bytes - maxBytes);
      while (offset < chunk.bytes.length && ((chunk.bytes[offset] ?? 0) & 0xc0) === 0x80) offset++;
      this.bytes -= offset;
      const removed = countLF(chunk.bytes.subarray(0, offset));
      this.lines -= removed;
      chunk.lines -= removed;
      chunk.bytes = chunk.bytes.subarray(offset);
      if (chunk.bytes.buffer.byteLength > maxBytes) chunk.bytes = Buffer.from(chunk.bytes);
    }
    if (this.head >= 256) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }
  since(after: number) {
    if (after < 0 || after > this.seq || this.seq - after >= this.offsets.length) return;
    const count = this.total - (this.offsets[after % this.offsets.length] ?? 0);
    if (count > this.bytes) return;
    const result = Buffer.allocUnsafe(count);
    let end = count;
    for (let i = this.chunks.length - 1; i >= this.head && end > 0; i--) {
      const bytes = this.chunks[i]?.bytes;
      if (!bytes) return;
      const n = Math.min(end, bytes.length);
      end -= n;
      bytes.copy(result, end, bytes.length - n);
    }
    if (!end) return { data: result.toString(), seq: this.seq };
  }
  snapshot() {
    return {
      seq: this.seq,
      data: Buffer.concat(
        this.chunks.slice(this.head).map((c) => c.bytes),
        this.bytes,
      ).toString("utf8"),
    };
  }
}
