import { join } from "node:path";
import { build } from "vite";

// Sandboxed preloads cannot import ESM or require arbitrary packages.
for (const [name, entry, format] of [
  ["main", "src/main.ts", "cjs"],
  ["preload", "src/preload.ts", "cjs"],
  ["worker", "src/worker.ts", "es"],
  ["fake", "../../packages/testing-agent/src/child.ts", "es"],
] as const) {
  await build({
    configFile: false,
    ssr: { noExternal: true },
    build: {
      ssr: join(import.meta.dirname, entry),
      target: "node24",
      emptyOutDir: name === "main",
      rolldownOptions: {
        external: ["electron"],
        output: {
          format,
          entryFileNames: name + (format === "cjs" ? ".cjs" : ".mjs"),
          codeSplitting: false,
        },
      },
    },
  });
}
