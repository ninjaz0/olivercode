import { limit } from "./archive.ts";
import type { Grid } from "./grid.ts";

export function decode(data: Uint8Array) {
  const bom =
    data[0] === 0xff && data[1] === 0xfe
      ? "utf-16le"
      : data[0] === 0xfe && data[1] === 0xff
        ? "utf-16be"
        : undefined;
  let odd = 0,
    even = 0;
  const count = Math.min(4096, data.length);
  for (let i = 0; i < count; i++)
    if (!data[i]) {
      if (i % 2) odd++;
      else even++;
    }
  const encoding =
    bom ??
    (odd > count / 8 && odd > even * 4
      ? "utf-16le"
      : even > count / 8 && even > odd * 4
        ? "utf-16be"
        : "utf-8");
  try {
    return { encoding, source: new TextDecoder(encoding, { fatal: true }).decode(data) };
  } catch {
    if (encoding !== "utf-8") throw new Error("invalid");
    return {
      encoding: "gb18030",
      source: new TextDecoder("gb18030", { fatal: true }).decode(data),
    };
  }
}
function guess(source: string) {
  const scores = new Map([
    [",", 0],
    [";", 0],
    ["\t", 0],
  ]);
  let quoted = false;
  for (const c of source.slice(0, 65536)) {
    if (c === '"') quoted = !quoted;
    if (!quoted) {
      if (c === "\n" || c === "\r") break;
      if (scores.has(c)) scores.set(c, (scores.get(c) ?? 0) + 1);
    }
  }
  return [...scores].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",";
}
export function csv(data: Uint8Array, path: string, override?: string): Grid {
  const { encoding, source } = decode(data);
  if (source.includes("\0")) throw new Error("invalid");
  const sep = /^(?:"sep=([,;\t])"|sep=([,;\t]))(?:\r\n?|\n)/i.exec(source);
  const delimiter =
    override ?? sep?.[1] ?? sep?.[2] ?? (/\.tsv$/i.test(path) ? "\t" : guess(source));
  // Index logical records. Only reconstruct the fields the viewer needs.
  const starts: number[] = [];
  let columns = 0;
  function scan(start: number, out?: string[]) {
    let first = start,
      quoted = false,
      count = 0;
    for (let i = start; i <= source.length; i++) {
      const c = source[i];
      if (c === '"') {
        if (quoted && source[i + 1] === '"') {
          i++;
          continue;
        }
        if (quoted || i === first) {
          quoted = !quoted;
          continue;
        }
      }
      if (!c && quoted) throw new Error("invalid");
      if (!quoted && (c === delimiter || c === "\r" || c === "\n" || !c)) {
        limit(++count <= 1024 && i - start <= 1048576);
        if (out) {
          const raw = source.slice(first, i);
          out.push(
            raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw,
          );
        }
        first = i + 1;
        if (c !== delimiter) {
          columns = Math.max(columns, count);
          return c === "\r" && source[i + 1] === "\n" ? i + 2 : i + 1;
        }
      }
    }
    throw new Error("invalid");
  }
  for (let i = sep?.[0].length ?? 0; i < source.length; ) {
    limit(starts.length < 500000);
    starts.push(i);
    i = scan(i);
  }
  return {
    summary: {
      sheet: 0,
      sheets: [{ name: "" }],
      rows: starts.length,
      columns,
      delimiter,
      encoding,
    },
    merges: [],
    row(index) {
      const out: string[] = [];
      const offset = starts[index];
      if (offset !== undefined) scan(offset, out);
      return out;
    },
  };
}
