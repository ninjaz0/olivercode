import { limit } from "./archive.ts";
import { Blocks, type Reader } from "./documents.ts";
import { t } from "./text.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
function string(value: unknown) {
  return typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.filter((s) => typeof s === "string").join("")
      : "";
}
export async function notebook(file: Blob): Promise<Reader> {
  limit(file.size <= 8 * 1024 * 1024);
  const { cells } = object(JSON.parse(await file.text()));
  if (!Array.isArray(cells)) throw new Error("unsupported");
  limit(cells.length <= 1000);
  return async () => {
    const blocks = new Blocks();
    for (const [n, raw] of cells.entries()) {
      const cell = object(raw);
      blocks.add({ kind: "note", value: t.cell(n + 1) });
      blocks.add({ kind: cell.cell_type === "code" ? "code" : "p", value: string(cell.source) });
      if (!Array.isArray(cell.outputs)) continue;
      limit(cell.outputs.length <= 100);
      for (const output of cell.outputs) {
        const item = object(output);
        const data = object(item.data);
        const image = string(data["image/png"] ?? data["image/jpeg"]);
        const text = string(item.text ?? data["text/plain"] ?? item.evalue);
        if (image)
          await blocks.image(
            async () => new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))]),
          );
        else if (text) blocks.add({ kind: "p", value: text });
        else blocks.add({ kind: "note", value: t.outputOmitted });
      }
    }
    return { index: 0, names: [t.notebook], blocks: blocks.items, notice: t.staticNotebook };
  };
}
