import { type AppClient, type TerminalInfo, terminalSecret } from "@olivercode/contracts";
import type { IBuffer, Terminal } from "@xterm/xterm";
import { draftFor } from "../../composer/draft.ts";
import { pasteText } from "./loginInput.ts";
import { t } from "./text.ts";

export function selectedText(raw: string) {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trimEnd();
}

export function quoteText(info: Pick<TerminalInfo, "loginAgentId">, raw: string) {
  if (info.loginAgentId) return;
  const plain = selectedText(pasteText(raw).replaceAll("\t", "  ")).trimEnd();
  if (!plain.trim()) return;
  if (terminalSecret(plain)) return { text: "", clipped: false };
  const clipped = plain.length > 4000;
  const text = clipped ? `${plain.slice(0, 3999).replace(/[\ud800-\udbff]$/, "")}…` : plain;
  return { clipped, text };
}
export function quoteTerminalSelection(
  client: AppClient,
  taskId: string,
  info: TerminalInfo,
  raw: string,
) {
  if (info.taskId && taskId !== info.taskId) return;
  const selection = quoteText(info, raw);
  if (!selection) return;
  const { text, clipped } = selection;
  if (!text) return t.sensitive;
  draftFor(client, taskId).add({
    id: crypto.randomUUID(),
    label: t.quoted(text.slice(0, 28).replace(/\n/g, " ")),
    reference: [t.reference, ...text.split("\n").map((line) => `> ${line}`)].join("\n"),
  });
  return clipped ? t.clipped : t.added;
}

type Screen = Pick<Terminal, "cols" | "getSelectionPosition" | "select" | "scrollToLine" | "rows">;
type Match = { x: number; y: number; length: number };
function column(row: ReturnType<IBuffer["getLine"]>, index: number, cols: number) {
  let units = 0;
  if (!row) return 0;
  for (let x = 0; x < cols; x++) {
    const cell = row.getCell(x);
    if (!cell?.getWidth()) continue;
    if (units >= index) return x;
    units += cell.getChars().length || 1;
  }
  return cols;
}
// Compare logical lines and translate only actual hits to display cells. A
// wrapped line may contain double-width glyphs, surrogate pairs and combining marks.
export function findInTerminal(term: Screen, buffer: IBuffer, query: string, backwards = false) {
  const needle = query.toLowerCase();
  if (!needle) return false;
  const selection = term.getSelectionPosition()?.start;
  const anchor = selection ? selection.y * term.cols + selection.x : backwards ? Infinity : -1;
  let first: Match | undefined;
  let found: Match | undefined;
  for (let y = 0; y < buffer.length && (!found || backwards); y++) {
    const start = y;
    const offsets: number[] = [];
    let text = "";
    do {
      offsets.push(text.length);
      text += buffer.getLine(y)?.translateToString(!buffer.getLine(y + 1)?.isWrapped) ?? "";
      if (!buffer.getLine(y + 1)?.isWrapped) break;
      y++;
    } while (y < buffer.length);
    const line = text.toLowerCase();
    const indexAt = (i: number) => {
      const row = offsets.findLastIndex((n) => n <= i);
      return (
        (start + row) * term.cols +
        column(buffer.getLine(start + row), i - (offsets[row] ?? 0), term.cols)
      );
    };
    // Only one candidate on either side of the current selection is needed.
    const same = selection && selection.y >= start && selection.y <= y;
    const cursor = same
      ? (offsets[selection.y - start] ?? 0) +
        (buffer.getLine(selection.y)?.translateToString(false, 0, selection.x).length ?? 0)
      : 0;
    const any = backwards ? line.lastIndexOf(needle) : line.indexOf(needle);
    if (any < 0) continue;
    const hit = (index: number) => {
      const pos = indexAt(index);
      return {
        x: pos % term.cols,
        y: Math.floor(pos / term.cols),
        length: Math.max(1, indexAt(index + needle.length) - pos),
      };
    };
    if (!first || backwards) first = hit(any);
    const i = !same
      ? any
      : backwards
        ? cursor
          ? line.lastIndexOf(needle, cursor - 1)
          : -1
        : line.indexOf(needle, cursor + 1);
    if (i >= 0 && (backwards ? indexAt(i) < anchor : indexAt(i) > anchor)) found = hit(i);
  }
  const hit = found ?? first;
  if (!hit) return false;
  term.scrollToLine(Math.max(0, hit.y - Math.floor(term.rows / 2)));
  term.select(hit.x, hit.y, hit.length);
  return true;
}
