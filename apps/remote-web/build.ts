import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import { raster } from "../desktop/local/icons.ts";

const root = import.meta.dirname;
const out = join(root, "dist");
await build({ root, build: { target: "es2022" } });
for (const n of [180, 192, 512]) await writeFile(join(out, `icon${n}.png`), raster(n));
const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) =>
  f.isFile(),
);
const hash = createHash("sha256");
const urls = [];
for (const f of files) {
  const path = join(f.parentPath, f.name);
  hash.update(await readFile(path));
  urls.push(f.name === "index.html" ? "/" : path.slice(out.length).replaceAll("\\", "/"));
}
const worker = await readFile(join(root, "src/sw.js"), "utf8");
const id = hash.update(worker).digest("hex").slice(0, 16);
await writeFile(
  join(out, "sw.js"),
  `const version="oc-shell-${id}",shell=${JSON.stringify(urls)};\n${worker}`,
);
