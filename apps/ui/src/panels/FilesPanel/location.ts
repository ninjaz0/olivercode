import { type FilePosition, go } from "../../app/route.ts";

type FileTarget = { path: string; line?: number; column?: number };
const positive = (n: number) => (Number.isSafeInteger(n) && n > 0 ? n : 1);

// File names are opaque. Only a link with a location requests the source view.
export function openFileAt(taskId: string, { path, line, column = 1 }: FileTarget) {
  const filePosition =
    line === undefined ? undefined : { line: positive(line), column: positive(column) };
  go({ page: "task", taskId, panel: "files", path, filePosition });
}

export function lineIndex(count: number, position: FilePosition) {
  return Math.min(positive(position.line), Math.max(1, count)) - 1;
}

// Columns are one-based UTF-16 offsets, as in Chromium's text selection APIs.
// Expand both halves of a surrogate pair to the same visible character.
export function columnRange(text: string, column: number) {
  let start = Math.min(positive(column) - 1, Math.max(0, text.length - 1));
  if (/[\uDC00-\uDFFF]/.test(text[start] ?? "") && /[\uD800-\uDBFF]/.test(text[start - 1] ?? ""))
    start--;
  const end = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
  return { start, end: Math.min(text.length, end) };
}

// Editor values have already been normalized to LF. Scan once without allocating
// a second array containing every line of a large draft.
export function draftRange(value: string, position: FilePosition) {
  let offset = 0,
    row = 0;
  while (row + 1 < position.line) {
    const next = value.indexOf("\n", offset);
    if (next < 0) break;
    offset = next + 1;
    row++;
  }
  const newline = value.indexOf("\n", offset);
  const { start, end } = columnRange(
    value.slice(offset, newline === -1 ? undefined : newline),
    position.column,
  );
  return { row, start: offset + start, end: offset + end };
}

export function revealColumn(box: HTMLElement, row: number, column: number) {
  const line = box.querySelector<HTMLElement>(`[data-index="${row}"] > span:last-child`);
  if (!line) return false;
  const { start, end } = columnRange(line.textContent ?? "", column);
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  for (let part = walker.nextNode(); part; part = walker.nextNode()) {
    const next = offset + (part.textContent?.length ?? 0);
    if (start >= offset && start < next) range.setStart(part, start - offset);
    if (end <= next) {
      range.setEnd(part, end - offset);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const rect = range.getBoundingClientRect();
      const bounds = box.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right)
        box.scrollLeft += rect.left - bounds.left - box.clientWidth / 2;
      if (rect.top < bounds.top || rect.bottom > bounds.bottom)
        box.scrollTop += rect.top - bounds.top - box.clientHeight / 2;
      return true;
    }
    offset = next;
  }
  return false;
}
