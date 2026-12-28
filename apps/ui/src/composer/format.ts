export type Format =
  "bold" | "italic" | "code" | "bullets" | "numbers" | "quote" | "heading" | "fence";
export type Edit = { from: number; to: number; value: string; start?: number; end?: number };
const prefixes = { bullets: "- ", numbers: "1. ", quote: "> ", heading: "# " };

export function formatText(text: string, start: number, end: number, kind: Format): Edit {
  const selected = text.slice(start, end);
  if (kind === "bold" || kind === "italic" || kind === "code") {
    const mark = kind === "bold" ? "**" : kind === "italic" ? "*" : "`";
    if (
      start >= mark.length &&
      text.slice(start - mark.length, start) === mark &&
      text.startsWith(mark, end)
    )
      return {
        from: start - mark.length,
        to: end + mark.length,
        value: selected,
        start: start - mark.length,
        end: end - mark.length,
      };
    return {
      from: start,
      to: end,
      value: mark + selected + mark,
      start: start + mark.length,
      end: end + mark.length,
    };
  }
  if (kind === "fence") {
    const ticks = "`".repeat(
      Math.max(3, ...(selected.match(/`+/g) ?? []).slice(0, 10000).map((s) => s.length + 1)),
    );
    const left = `${(start && text[start - 1] !== "\n" ? "\n" : "") + ticks}\n`;
    return {
      from: start,
      to: end,
      value: `${left + selected}\n${ticks}\n`,
      start: start + left.length,
      end: end + left.length,
    };
  }
  const from = text.slice(0, start).lastIndexOf("\n") + 1;
  const prefix = prefixes[kind];
  const value = text.slice(from, end).replace(/^(?!$)/gm, prefix) || prefix;
  return { from, to: end, value };
}

function insideFence(before: string) {
  let open = "";
  for (const match of before.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/gm)) {
    const token = match[1] ?? "";
    if (!open) open = token;
    else if (token[0] === open[0] && token.length >= open.length && !match[2]?.trim()) open = "";
  }
  return open;
}
export function continueLine(
  text: string,
  start: number,
  end: number,
  key: string,
  shift: boolean,
): Edit | undefined {
  if (start !== end || !["Enter", "Tab", "Backspace"].includes(key)) return;
  const before = text.slice(0, start);
  const from = before.lastIndexOf("\n") + 1;
  const line = before.slice(from);
  const indent = line.match(/^[\t ]*/)?.[0] ?? "";
  const fence = insideFence(before);
  if (fence) {
    if (key === "Enter" && shift && !line.trim()) {
      const next = text.slice(start);
      const closer = next.match(/^\n[ \t]*(`{3,}|~{3,})[ \t]*(?:\n|$)/);
      if (closer?.[1]?.startsWith(fence))
        return { from, to: start + closer[0].length, value: `${fence}\n` };
      return { from, to: end, value: `${fence}\n` };
    }
    if (key === "Enter") return { from: start, to: end, value: `\n${indent}` };
    if (key === "Tab" && !shift) return { from: start, to: end, value: "  " };
    if (key === "Tab" && shift && indent) return outdent(from, indent, start);
    return;
  }
  const list = line.match(/^(\s*)([-*+]|\d{1,8}[.)]|>)\s+(.*)$/);
  if (!list) return;
  const marker = list[2] ?? "-";
  if (key === "Tab")
    return shift ? outdent(from, indent, start) : { from, to: from, value: "  ", start: start + 2 };
  if (key === "Backspace" && list[3]) return;
  if (!list[3]?.trim()) {
    if (indent) return outdent(from, indent, start);
    return { from, to: end, value: "" };
  }
  const token = marker.replace(/^\d+/, (n) => String(Number(n) + 1));
  return { from: start, to: end, value: `\n${indent}${token} ` };
}
function outdent(from: number, indent: string, start: number) {
  if (!indent) return;
  const n = indent.startsWith("  ") ? 2 : 1;
  return { from, to: from + n, value: "", start: start - n };
}
// One native edit keeps undo/redo in the same history as typing and IME commits.
export function applyEdit(input: HTMLTextAreaElement, edit: Edit) {
  const { from, to, value, start = from + value.length, end = start } = edit;
  input.focus({ preventScroll: true });
  input.setSelectionRange(from, to);
  if (!document.execCommand(value ? "insertText" : "delete", false, value)) {
    input.setRangeText(value, from, to, "end");
    input.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }),
    );
  }
  input.setSelectionRange(start, end);
  input.dispatchEvent(new Event("select", { bubbles: true }));
}
