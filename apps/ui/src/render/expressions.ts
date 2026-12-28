export interface Expression {
  start: number;
  kind: "tex" | "mermaid";
  block: boolean;
  content: string;
  source: string;
}
export interface Prepared {
  markdown: string;
  terms: Record<string, Expression>;
}

// Protect code spans and fences before Markdown interprets TeX escapes and underscores.
// Only complete delimiters become code tokens. The original message remains the search/copy value.
export function prepare(source: string): Prepared {
  const terms: Record<string, Expression> = Object.create(null);
  if (source.length > 262144 || !/[\x60$\\~]/.test(source)) return { markdown: source, terms };
  const prefix = "oc-expression-";
  if (source.includes(prefix)) return { markdown: source, terms };
  let serial = 0,
    work = 0;
  let start = 0,
    i = 0,
    markdown = "";
  function replace(end: number, kind: Expression["kind"], block: boolean, content: string) {
    const token = prefix + serial++;
    terms[token] = { start: i, kind, block, content, source: source.slice(i, end) };
    markdown += `${source.slice(start, i)}\x60${token}\x60`;
    start = end;
    i = end;
  }
  function endLine(index: number) {
    const stop = source.indexOf("\n", index);
    return stop === -1 ? source.length : stop;
  }
  while (i < source.length && serial < 64) {
    if (i === 0 || source[i - 1] === "\n") {
      const stop = endLine(i),
        line = source.slice(i, stop);
      if (/^(?: {4}|\t)/.test(line)) {
        i = stop + 1;
        continue;
      }
      const open = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
      if (open?.[1]) {
        const fence = open[1],
          type = open[2]?.trim().toLowerCase();
        let next = stop + 1,
          found = false;
        while (next < source.length) {
          const last = endLine(next),
            marker = source.slice(next, last).trim();
          if (marker.startsWith(fence) && /^(?:\x60+|~+)$/.test(marker)) {
            if (type === "mermaid" || type === "tex" || type === "math" || type === "latex")
              replace(
                last,
                type === "mermaid" ? "mermaid" : "tex",
                true,
                source.slice(stop + 1, next).trim(),
              );
            i = last;
            found = true;
            break;
          }
          next = last + 1;
        }
        if (!found) break;
        continue;
      }
    }
    if (source[i] === "\x60") {
      let end = i + 1;
      while (source[end] === "\x60") end++;
      const marker = source.slice(i, end);
      const close = source.indexOf(marker, end);
      i = close < 0 ? end : close + marker.length;
      continue;
    }
    const s = source.slice(i, i + 2);
    const opener =
      s === "$$" || s === "\\(" || s === "\\[" ? s : source[i] === "$" ? "$" : undefined;
    if (!opener) {
      i += source[i] === "\\" ? 2 : 1;
      continue;
    }
    const block = opener === "$$" || opener === "\\[";
    const closer = opener === "\\[" ? "\\]" : opener === "\\(" ? "\\)" : opener;
    const from = i + opener.length;
    let end = from;
    while (end < source.length && end - from <= 16384) {
      if (++work > source.length * 4) return { markdown: source, terms: {} };
      if (!block && source[end] === "\n") break;
      if (source.startsWith(closer, end)) break;
      end += source[end] === "\\" ? 2 : 1;
    }
    const content = source.slice(from, end);
    if (
      !source.startsWith(closer, end) ||
      !content.trim() ||
      content.includes("\x60") ||
      (opener === "$" && (/^\s|\s$|^\d[\d,.]*$/.test(content) || /\d/.test(source[end + 1] ?? "")))
    ) {
      i = from;
      continue;
    }
    replace(end + closer.length, "tex", block, content.trim());
  }
  return { markdown: markdown + source.slice(start), terms };
}

// A complete expression belongs to the page containing its opening delimiter.
// Use original offsets so text search and the next page keep the same cursors.
export function expressionPage(text: string, terms: Prepared["terms"], start: number, end: number) {
  const parts: (string | Expression)[] = [];
  let cursor = start;
  for (const term of Object.values(terms)) {
    if (term.start >= end) break;
    const stop = term.start + term.source.length;
    if (stop <= start || term.source.length > 8192) continue;
    if (term.start >= start) {
      if (term.start > cursor) parts.push(text.slice(cursor, term.start));
      parts.push(term);
    }
    cursor = stop;
  }
  if (cursor < end) parts.push(text.slice(cursor, end));
  return parts;
}
