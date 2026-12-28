/// <reference types="node" />
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

// The desktop document cannot fetch arbitrary URLs. Embed the local resources in
// a lazy JS chunk and use an exact filename lookup even for malformed PDFs.
export function previewAssets(): Plugin {
  const require = createRequire(import.meta.url);
  const pdf = dirname(require.resolve("pdfjs-dist/package.json"));
  const key = "virtual:pdf-resources";
  const root = (name: string) =>
    realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../../node_modules", name));
  const mermaid = root("beautiful-mermaid");
  return {
    name: "preview-assets",
    // Select the library's DOM-free implementation for both Vite dev and built workers.
    config() {
      return {
        resolve: {
          alias: {
            "decode-named-character-reference": require.resolve("decode-named-character-reference"),
          },
        },
      };
    },
    resolveId(id) {
      if (id === key) return `\0${key}`;
    },
    load(id) {
      if (id !== `\0${key}`) return;
      const files: Record<string, string> = {};
      for (const dir of ["cmaps", "standard_fonts"]) {
        for (const name of readdirSync(join(pdf, dir))) {
          if (/\.(bcmap|ttf|pfb)$/.test(name))
            files[name] = readFileSync(join(pdf, dir, name)).toString("base64");
        }
      }
      return `export default ${JSON.stringify(files)}`;
    },
    generateBundle() {
      const thirdParty = [
        ["katex", root("katex"), "LICENSE"],
        ["beautiful-mermaid", mermaid, "LICENSE"],
        ["elkjs", join(mermaid, "../elkjs"), "LICENSE.md"],
        ["entities", join(mermaid, "../entities"), "LICENSE"],
        ["decode-named-character-reference", root("decode-named-character-reference"), "license"],
        [
          "character-entities",
          join(root("decode-named-character-reference"), "../character-entities"),
          "license",
        ],
        ["remark-parse", root("remark-parse"), "license"],
        ["unified", root("unified"), "license"],
        ["sax", dirname(require.resolve("sax/package.json")), "LICENSE.md"],
        ["sql.js", dirname(dirname(require.resolve("sql.js"))), "LICENSE"],
      ] as const;
      for (const [name, dir, license] of thirdParty)
        this.emitFile({
          type: "asset",
          fileName: `licenses/${name}.txt`,
          source: readFileSync(join(dir, license), "utf8"),
        });
      const names = [
        "LICENSE",
        "cmaps/LICENSE",
        "standard_fonts/LICENSE_FOXIT",
        "standard_fonts/LICENSE_LIBERATION",
      ];
      this.emitFile({
        type: "asset",
        fileName: "licenses/pdfjs-dist.txt",
        source: names.map((name) => readFileSync(join(pdf, name), "utf8")).join("\n"),
      });
    },
  };
}
