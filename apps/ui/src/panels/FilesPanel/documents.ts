import { type Archive, archive, limit } from "./archive.ts";
import { epub } from "./epub.ts";
import { raster } from "./image.ts";
import { notebook } from "./notebook.ts";
import { t } from "./text.ts";
import { children, type Element, links, nodes, textOf, xml } from "./xml.ts";

export type Block =
  | { kind: "title" | "p" | "code" | "note"; value: string }
  | { kind: "image"; blob: Blob }
  | { kind: "table"; rows: string[][] };
export type Reading = { index: number; names: string[]; blocks: Block[]; notice: string };
export type ReadRequest = { file: Blob; path: string } | { index: number };
export type Reader = (index: number) => Promise<Reading>;

export class Blocks {
  items: Block[] = [];
  private total = 0;
  private images = 0;
  add(block: Block) {
    limit(this.items.length < 2500);
    if ("value" in block) {
      if (!block.value.trim()) return;
      this.total += block.value.length;
    }
    if (block.kind === "table") {
      for (const row of block.rows) this.total += row.join("").length + row.length;
    }
    limit(this.total <= 1000000);
    this.items.push(block);
  }
  async image(file: () => Promise<Blob>) {
    limit(++this.images <= 16);
    try {
      const { blob } = await raster(await file(), 1024);
      this.add({ kind: "image", blob });
    } catch {
      this.add({ kind: "note", value: t.imageOmitted });
    }
  }
  async illustration(zip: Archive, name: string) {
    await this.image(async () => new Blob([await zip.part(name, 8 * 1024 * 1024)]));
  }
}
function runText(node: Element): string {
  if (["del", "instrText", "fldCode", "object", "oleObj", "script"].includes(node.tag)) return "";
  if (node.tag === "t") return textOf(node);
  if (node.tag === "br" || node.tag === "tab") return node.tag === "br" ? "\n" : "\t";
  return children(node).map(runText).join("");
}
export async function office(zip: Archive, owner: string) {
  const refs = await links(zip, owner);
  const tree = xml(await zip.part(owner, 12 * 1024 * 1024));
  const blocks = new Blocks();
  async function visit(node: Element) {
    if (
      ["object", "oleObj", "del", "script", "AlternateContent", "extLst", "altChunk"].includes(
        node.tag,
      )
    )
      return;
    if (node.tag === "tbl") {
      const rows = children(node)
        .filter((tr) => tr.tag === "tr")
        .map((tr) =>
          children(tr)
            .filter((tc) => tc.tag === "tc")
            .map(runText),
        );
      limit(rows.length <= 1000 && rows.every((row) => row.length <= 100));
      blocks.add({ kind: "table", rows });
    } else if (node.tag === "p") {
      const style = nodes(node, "pStyle").next().value?.attr["w:val"];
      blocks.add({
        kind: style?.match(/heading|title|标题/i) ? "title" : "p",
        value: runText(node),
      });
    } else if (node.tag === "blip") {
      const target = refs.get(node.attr["r:embed"] ?? "");
      if (target) await blocks.illustration(zip, target);
      return;
    } else {
      for (const child of children(node)) await visit(child);
      return;
    }
    for (const image of nodes(node, "blip")) await visit(image);
  }
  await visit(tree);
  return blocks.items;
}
export async function documentReader(file: Blob, path: string): Promise<Reader> {
  if (/\.ipynb$/i.test(path)) return notebook(file);
  const zip = await archive(file);
  if (/\.epub$/i.test(path)) return epub(zip);
  if (/\.doc[xm]$/i.test(path)) {
    return async () => ({
      index: 0,
      names: [t.body],
      notice: t.layout,
      blocks: await office(zip, "word/document.xml"),
    });
  }
  if (/\.ppt[xm]$/i.test(path)) {
    const owner = "ppt/presentation.xml";
    const refs = await links(zip, owner);
    const tree = xml(await zip.part(owner, 2 * 1024 * 1024));
    const slides = Array.from(nodes(tree, "sldId"), ({ attr }) => refs.get(attr["r:id"] ?? ""));
    limit(slides.length > 0 && slides.length <= 1000);
    const names = slides.map((_, i) => t.page(i + 1));
    return async (index) => {
      const slide = slides[index];
      if (!slide) throw new Error("unsupported");
      const blocks = await office(zip, slide);
      if (blocks[0]?.kind === "p") blocks[0].kind = "title";
      return { index, names, notice: t.layout, blocks };
    };
  }
  throw new Error("unsupported");
}
