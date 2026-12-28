import { type Archive, limit } from "./archive.ts";
import { Blocks, type Reader } from "./documents.ts";
import { t } from "./text.ts";
import { type Element, nodes, resolvePart, xml } from "./xml.ts";

export async function epub(zip: Archive): Promise<Reader> {
  if (zip.named("META-INF/encryption.xml") || zip.named("META-INF/rights.xml"))
    throw new Error("protected");
  const container = xml(await zip.part("META-INF/container.xml", 128 * 1024));
  const opf = nodes(container, "rootfile").next().value?.attr["full-path"];
  if (!opf) throw new Error("unsupported");
  const manifest = xml(await zip.part(opf, 1024 * 1024));
  const items = new Map<string, string>();
  for (const { attr } of nodes(manifest, "item")) {
    const path = resolvePart(opf, attr.href);
    if (attr.id && path) items.set(attr.id, path);
  }
  const chapters = Array.from(nodes(manifest, "itemref"), ({ attr }) =>
    items.get(attr.idref ?? ""),
  );
  limit(chapters.length > 0 && chapters.length <= 1000);
  const names = chapters.map((_, i) => t.chapter(i + 1));
  return async (index) => {
    const owner = chapters[index];
    if (!owner) throw new Error("unsupported");
    const tree = xml(await zip.part(owner, 4 * 1024 * 1024));
    const body = nodes(tree, "body").next().value;
    if (!body) throw new Error("unsupported");
    const blocks = new Blocks();
    let line = "";
    function finish(title = false) {
      blocks.add({ kind: title ? "title" : "p", value: line.trim() });
      line = "";
    }
    async function visit(item: Element) {
      const tag = item.tag.toLowerCase();
      if (
        [
          "style",
          "script",
          "template",
          "svg",
          "audio",
          "video",
          "iframe",
          "object",
          "embed",
          "form",
          "canvas",
          "noscript",
        ].includes(tag)
      )
        return;
      const title = /^h[1-6]$/.test(tag);
      const block =
        title ||
        ["section", "article", "p", "br", "li", "div", "tr", "blockquote", "pre"].includes(tag);
      if (block) finish();
      if (tag === "img") {
        finish();
        const path = resolvePart(owner ?? "", item.attr.src);
        if (path) await blocks.illustration(zip, path);
      }
      for (const part of item.parts)
        if (typeof part === "string") line += part;
        else await visit(part);
      if (block) finish(title);
    }
    await visit(body);
    finish();
    const title = blocks.items.find((b) => b.kind === "title");
    if (title && "value" in title)
      names[index] = `${t.chapter(index + 1)} · ${title.value.slice(0, 40)}`;
    return { index, names, notice: t.epub, blocks: blocks.items };
  };
}
