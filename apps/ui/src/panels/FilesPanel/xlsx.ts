import { archive, limit } from "./archive.ts";
import { cell, type Grid, type Range, rangeOf } from "./grid.ts";
import { t } from "./text.ts";
import { children, type Element, links, nodes, textOf, xml } from "./xml.ts";

const strings = (node: Element) => Array.from(nodes(node, "t"), textOf).join("");
function value(cell: Element, shared: string[], formats: number[]) {
  const childrenOfCell = children(cell);
  const v = childrenOfCell.find((n) => n.tag === "v");
  const raw = v ? textOf(v) : "";
  if (!raw && childrenOfCell.some((n) => n.tag === "f")) return t.uncalculated;
  if (cell.attr.t === "s") return shared[Number(raw)] ?? t.unknownValue;
  if (cell.attr.t === "inlineStr") return strings(cell);
  if (cell.attr.t === "b") return raw === "1" ? "TRUE" : "FALSE";
  const width = formats[Number(cell.attr.s)];
  // Never round-trip a stored number through JavaScript Number.
  return width && /^\d+$/.test(raw) ? raw.padStart(width, "0") : raw;
}
export async function workbook(file: Blob) {
  const zip = await archive(file);
  const path = "xl/workbook.xml";
  const book = xml(await zip.part(path));
  const files = await links(zip, path);
  const sheets = Array.from(nodes(book, "sheet"), ({ attr }, i) => ({
    name: attr.name ?? String(i + 1),
    hidden: !!attr.state && attr.state !== "visible",
  }));
  const paths = Array.from(nodes(book, "sheet"), ({ attr }) => files.get(attr["r:id"] ?? ""));
  limit(sheets.length > 0 && sheets.length <= 100);
  const shared: string[] = [],
    formats: number[] = [];
  if (zip.named("xl/sharedStrings.xml"))
    xml(await zip.part("xl/sharedStrings.xml", 24 * 1024 * 1024), (node) => {
      if (node.tag !== "si") return false;
      limit(shared.length < 500000);
      shared.push(strings(node));
      return true;
    });
  if (zip.named("xl/styles.xml")) {
    const styles = xml(await zip.part("xl/styles.xml", 2 * 1024 * 1024));
    const custom = new Map<string, number>();
    for (const { attr } of nodes(styles, "numFmt")) {
      const fmt = attr.formatCode ?? "";
      if (attr.numFmtId && /^0{1,128}$/.test(fmt)) custom.set(attr.numFmtId, fmt.length);
    }
    for (const group of nodes(styles, "cellXfs"))
      for (const { attr } of nodes(group, "xf")) formats.push(custom.get(attr.numFmtId ?? "") ?? 0);
  }
  async function sheet(index: number): Promise<Grid> {
    const path = paths[index];
    if (!path) throw new Error("unsupported");
    const rows: string[][] = [];
    const merges: Range[] = [];
    let columns = 0,
      slots = 0,
      next = 0,
      rowCount = 0;
    xml(await zip.part(path, 80 * 1024 * 1024), (node) => {
      if (node.tag === "mergeCell") {
        const [a, b] = node.attr.ref?.split(":") ?? [];
        if (a && b) {
          limit(merges.length < 4096);
          const merge = rangeOf(cell(a), cell(b));
          merges.push(merge);
          columns = Math.max(columns, merge.end.c + 1);
          rowCount = Math.max(rowCount, merge.end.r + 1);
        }
        return true;
      }
      if (node.tag !== "row") return false;
      const r = node.attr.r ? Number(node.attr.r) - 1 : next;
      limit(Number.isInteger(r) && r >= next && r < 500000);
      next = r + 1;
      const row: string[] = [];
      for (const item of children(node)) {
        if (item.tag !== "c") continue;
        const p = item.attr.r ? cell(item.attr.r) : { r, c: row.length };
        limit(p.r === r && p.c >= row.length && p.c < 1024);
        row[p.c] = value(item, shared, formats);
      }
      slots += row.length;
      limit(slots <= 3500000);
      columns = Math.max(columns, row.length);
      rows[r] = row;
      return true;
    });
    return {
      summary: {
        sheets,
        sheet: index,
        rows: Math.max(rowCount, rows.length),
        columns,
        note: t.cached,
      },
      merges,
      row: (i) => rows[i] ?? [],
    };
  }
  return {
    sheet,
    first: Math.max(
      0,
      sheets.findIndex((item) => !item.hidden),
    ),
  };
}
