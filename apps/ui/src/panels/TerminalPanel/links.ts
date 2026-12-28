import type { IBufferRange } from "@xterm/xterm";
import { projectPath } from "../../pages/task/path.ts";
import { type BufferReader, loginLinks, loginUrl, wrappedLine } from "./loginInput.ts";

type FileAt = { path: string; line?: number; column?: number };
export type Destination = { url: string } | FileAt | { outside: true };

export function destination(dir: string, raw: string, remote = false): Destination | undefined {
  const url = loginUrl(raw);
  if (url) return { url };
  if (
    remote ||
    raw.length > 8192 ||
    /[\p{Cc}\p{Bidi_Control}]|^[~]|^[\\/]{2}|^[^\\/]*@[^\\/]*:|:\/\//u.test(raw)
  )
    return;
  const value = raw.replace(/\((\d+),(\d+)\)$/, ":$1:$2");
  const match = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(value);
  if (!match?.[1] || /:/.test(match[1].replace(/^[a-z]:[\\/]/i, ""))) return;
  const path = projectPath(dir, match[1]);
  if (!path || path === "." || /[\\:]|(?:^|\/)\.{1,2}(?:\/|$)|\/$/.test(path))
    return { outside: true };
  if (!match[2]) return { path };
  const line = Number(match[2]),
    column = Number(match[3] ?? 1);
  if (!line || !column || line > 1e8 || column > 1e8) return;
  return { path, line, column };
}

// Consume whole URI-like tokens before considering filenames. Never turn
// the suffix of a foreign URI or a user@host:path into a local relative link.
const tokens =
  /(?:^|[\s(（<[])(?:"([^"\r\n]+)"|'([^'\r\n]+)'|((?:[a-z]:[\\/]|\.\.?[\\/]|\/)[^"'<>\r\n]{1,1024}?\.[\p{L}\d_-]+(?::\d+(?::\d+)?|\(\d+,\d+\))(?=[\s),，。]|$))|([^\s<>"'，。；、（）]+))/giu;
export function fileLinks(buffer: BufferReader, cols: number, line: number, dir: string) {
  const row = wrappedLine(buffer, cols, line);
  if (!row) return [];
  const { text, points } = row;
  const links: { text: string; range: IBufferRange }[] = [];
  for (const m of text.matchAll(tokens)) {
    let raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? "";
    const offset = m.index + m[0].indexOf(raw);
    if (!m[1] && !m[2]) raw = raw.replace(/[,;:\]]+$/, "").replace(/(?<!\d,\d)\)$/, "");
    else raw += /^:\d+(?::\d+)?/.exec(text.slice(m.index + m[0].length))?.[0] ?? "";
    if (!/\.[\p{L}\d_-]+(?::\d+(?::\d+)?|\(\d+,\d+\))?$/u.test(raw)) continue;
    const to = destination(dir, raw);
    if (!to || "url" in to) continue;
    const start = points[offset],
      end = points[offset + raw.length - 1];
    if (start && end && start.y <= line && end.y >= line)
      links.push({ text: raw, range: { start, end } });
  }
  return links;
}

export function linksFor(
  buffer: BufferReader,
  cols: number,
  line: number,
  dir: string,
  files: boolean,
) {
  return [...loginLinks(buffer, cols, line), ...(files ? fileLinks(buffer, cols, line, dir) : [])];
}
export function linkClick(
  event: Pick<MouseEvent, "button" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  mac: boolean,
) {
  return (
    event.button === 0 &&
    !event.altKey &&
    !event.shiftKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}
