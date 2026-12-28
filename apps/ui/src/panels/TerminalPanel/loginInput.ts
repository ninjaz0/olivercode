import type { IBufferCell, IBufferCellPosition, IBufferRange } from "@xterm/xterm";

export function loginUrl(value: string) {
  if (
    value.length > 8192 ||
    !/^https?:\/\//i.test(value) ||
    /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(value)
  )
    return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Terminal output can be incomplete while a line is still being written.
  }
}

export interface BufferReader {
  getLine(index: number):
    | {
        isWrapped: boolean;
        getCell(index: number): Pick<IBufferCell, "getChars" | "getWidth"> | undefined;
      }
    | undefined;
}
type Link = { text: string; range: IBufferRange };

// xterm uses 1-based cell positions. One character can span several cells or
// several UTF-16 units, and long sign-in URLs often wrap to the next row.
export function wrappedLine(buffer: BufferReader, cols: number, line: number) {
  if (cols < 1 || line < 1) return;
  let first = line - 1;
  let last = first;
  while (first > 0 && buffer.getLine(first)?.isWrapped) {
    first--;
    if ((last - first) * cols > 16384) return;
  }
  while (buffer.getLine(last + 1)?.isWrapped) {
    last++;
    if ((last - first) * cols > 16384) return;
  }
  let text = "";
  const points: IBufferCellPosition[] = [];
  for (let y = first; y <= last; y++) {
    const row = buffer.getLine(y);
    if (!row) return;
    for (let x = 0; x < cols; x++) {
      const cell = row.getCell(x);
      if (!cell?.getWidth()) continue;
      const chars = cell.getChars() || " ";
      if (text.length + chars.length > 32768) return;
      text += chars;
      for (let i = 0; i < chars.length; i++) points.push({ x: x + 1, y: y + 1 });
    }
  }
  return { text, points };
}
export function loginLinks(buffer: BufferReader, cols: number, line: number): Link[] {
  const row = wrappedLine(buffer, cols, line);
  if (!row) return [];
  const { text, points } = row;
  const links: Link[] = [];
  for (const match of text.matchAll(/(?<![\w+.:/-])https?:\/\/[^\s<>"'\x60，。；、（）]+/giu)) {
    const value = match[0]
      .replace(/[.,;:!]+$/, "")
      .replace(/\)$/, (c) => (match[0].includes("(") ? c : ""));
    const start = points[match.index];
    const end = points[match.index + value.length - 1];
    if (start && end && start.y <= line && end.y >= line && loginUrl(value))
      links.push({ text: value, range: { start, end } });
  }
  return links;
}

export function pasteText(raw: string) {
  return raw
    .replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
}

export function loginCode(raw: string) {
  const code = pasteText(raw).trim();
  return /[\n\t]/.test(code) ? undefined : code;
}
