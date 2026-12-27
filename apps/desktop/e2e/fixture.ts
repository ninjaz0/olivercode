import { copyFile, cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Observe this test's own processes or preload in a private copy. No test
// switches, alternate entry points or instrumentation ship with the app.
export async function fixture(dir: string, data: string, kind: "engine" | "ui") {
  const desktop = join(data, "fixture", "desktop");
  const ui = join(desktop, "dist", "ui");
  await cp(join(dir, "dist"), join(desktop, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith("/adapters") && !path.endsWith("\\adapters"),
  });
  await copyFile(join(dir, "package.json"), join(desktop, "package.json"));
  if (kind === "engine") {
    const saver = join(desktop, "dist", "replace.mjs");
    await writeFile(
      saver,
      `import { appendFileSync as trackPid } from "node:fs";
    trackPid(${JSON.stringify(join(data, "savers"))}, process.pid + "\\n");
    ${await readFile(saver, "utf8")}`,
    );
    const main = join(desktop, "dist", "main.cjs");
    await writeFile(
      main,
      `
      {
        const {utilityProcess,Tray} = require("electron");
        const setMenu = Tray.prototype.setContextMenu;
        Tray.prototype.setContextMenu = function(menu) {
          globalThis.testTray = menu;
          return setMenu.call(this, menu);
        };
        const original = utilityProcess.fork.bind(utilityProcess);
        globalThis.starts = 0;
        globalThis.engineReady = 0;
        utilityProcess.fork = (...args) => {
          globalThis.starts++;
          const child = original(...args);
          child.on("message", (msg) => {
            if (msg.type === "ready") globalThis.engineReady++;
          });
          return globalThis.testEngine = child;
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
