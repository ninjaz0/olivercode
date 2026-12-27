import { copyFile, cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Observe this test's own processes or preload in a private copy. No test
// switches, alternate entry points or instrumentation ship with the app.
export async function fixture(dir: string, data: string, kind: "engine" | "ui") {
  const desktop = join(data, "fixture", "desktop");
  const ui = join(data, "fixture", "ui", "dist");
  await cp(join(dir, "dist"), join(desktop, "dist"), { recursive: true });
  await copyFile(join(dir, "package.json"), join(desktop, "package.json"));
  await cp(join(dir, "../ui/dist"), ui, { recursive: true });
  if (kind === "engine") {
    const main = join(desktop, "dist", "main.cjs");
    await writeFile(
      main,
      `
      {
        const {utilityProcess} = require("electron");
        const original = utilityProcess.fork.bind(utilityProcess);
        globalThis.starts = 0;
        utilityProcess.fork = (...args) => {
          globalThis.starts++;
          return globalThis.testEngine = original(...args);
        };
      }
    ${await readFile(main, "utf8")}`,
    );
  } else {
    const assets = join(ui, "assets");
    await writeFile(
      join(assets, "probe.js"),
      "self.onmessage = e => self.postMessage([e.data + 1, typeof require]);",
    );
    await copyFile(
      join(dir, "../ui/node_modules/@xterm/xterm/lib/xterm.mjs"),
      join(assets, "xterm.js"),
    );
    await copyFile(
      join(dir, "../ui/node_modules/@xterm/xterm/css/xterm.css"),
      join(assets, "xterm.css"),
    );
    const preload = join(desktop, "dist", "preload.cjs");
    await writeFile(
      preload,
      `
      globalThis.MutationObserver = class extends MutationObserver {
        constructor(callback) {
          let calls = 0, elapsed = 0;
          super((...args) => {
            const begin = performance.now();
            callback(...args);
            elapsed += performance.now() - begin;
            document.documentElement.dataset.observer = JSON.stringify({ calls: ++calls, elapsed });
          });
        }
      };
    ${await readFile(preload, "utf8")}`,
    );
  }
  return desktop;
}
