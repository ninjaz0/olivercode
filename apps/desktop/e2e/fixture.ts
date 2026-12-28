import { appendFile, copyFile, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function readLog(data: string) {
  const dir = join(data, "logs");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".log")).sort();
  return (await Promise.all(files.map((name) => readFile(join(dir, name), "utf8")))).join("");
}

// Observe this test's own processes or preload in a private copy. No test
// switches, alternate entry points or instrumentation ship with the app.
export type Fixture =
  | "widget"
  | "engine"
  | "service-dev"
  | "service-test"
  | "ui"
  | "window"
  | "spawn"
  | "assembly"
  | "database"
  | "unload"
  | "document"
  | "settings"
  | "snapshot";
export async function fixture(dir: string, data: string, kind: Fixture) {
  const desktop = join(data, "fixture", "desktop");
  const ui = join(desktop, "dist", "ui");
  await cp(join(dir, "dist"), join(desktop, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith("/adapters") && !path.endsWith("\\adapters"),
  });
  await copyFile(join(dir, "package.json"), join(desktop, "package.json"));
  if (kind === "service-dev" || kind === "service-test") {
    // Patch only the simulation factory in the temporary worker. The app
    // cannot select arbitrary executables or negotiate a synthetic agent.
    const worker = join(desktop, "dist", "worker.mjs");
    const peer = join(dir, "../../packages/engine/test/service-peer.mjs");
    const code = await readFile(worker, "utf8");
    const stub = code
      .replace(
        "args: [adapter.script, dir],",
        `args: [${JSON.stringify(peer)}, "${kind.slice(8)}"],`,
      )
      .replace("modes: testingModes,", 'driverId: "claude", adapterVersion: "0.120.1",');
    if (!stub.includes(JSON.stringify(peer)) || stub.includes("modes: testingModes,"))
      throw Error("missing simulation factory");
    await writeFile(worker, stub);
  }
  if (kind === "unload")
    await appendFile(
      join(desktop, "dist", "preload.cjs"),
      '\nwindow.addEventListener("beforeunload", () => require("electron").ipcRenderer.sendSync("test:unload"));\n',
    );
  if (kind === "assembly" || kind === "database") {
    // The selected read has no timeout. It can only be released by
    // cancellation from the product's own close handler. These names share the
    // bundle's top level, so they must never match one of its own.
    const file = kind === "assembly" ? "settings.json" : "selected.json";
    const worker = join(desktop, "dist", "worker.mjs");
    await writeFile(
      worker,
      `
      import testIO from "node:fs/promises";
      import { writeFileSync as testMark } from "node:fs";
      import { syncBuiltinESMExports as testSync } from "node:module";
      {
        const read = testIO.readFile;
        testIO.readFile = async (file, ...args) => {
          if (String(file).endsWith(${JSON.stringify(file)})) {
            const {signal} = args[0];
            await new Promise(resolve => {
              signal.addEventListener("abort", resolve, { once: true });
              testMark("assembling", "");
            });
          }
          return read(file, ...args);
        };
        testSync();
      }
      ${await readFile(worker, "utf8")}`,
    );
  }
  if (kind !== "ui") {
    const main = join(desktop, "dist", "main.cjs");
    await writeFile(
      main,
      `
      {
        const {utilityProcess,Tray,ipcMain,app} = require("electron");
        const phase = ${JSON.stringify(kind)};
        function delay() {
          globalThis.delayed = true;
          return new Promise(resolve => globalThis.resume = resolve);
        }
        if (phase === "window") {
          const io = require("node:fs/promises");
          const read = io.readFile;
          io.readFile = async (file, ...args) => {
            if (String(file).endsWith("window.json")) await delay();
            return read(file, ...args);
          };
        }
        if (phase === "document")
          app.once("browser-window-created", (_event, win) => { win.loadURL = delay; });
        if (phase === "snapshot" || phase === "settings") {
          const handle = ipcMain.handle.bind(ipcMain);
          ipcMain.handle = (key, run) => handle(key, async (event, call, ...rest) => {
            const block = phase === "settings"
              ? call?.service === "settings" && call.method === "get"
              : call?.service === "engine" && call.input.type === "tasks";
            if (key === "oc:call" && block) await delay();
            return run(event, call, ...rest);
          });
        }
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
          if (phase === "spawn") {
            const once = child.once.bind(child);
            child.once = (name, run) => once(name, name === "spawn"
              ? () => delay().then(run) : run);
          }
          child.on("message", (msg) => {
            if (msg.type === "ready") globalThis.engineReady++;
          });
          return globalThis.testEngine = child;
        };
      }
    ${await readFile(main, "utf8")}
    ${kind === "widget" ? "globalThis.testDocument=toolDocument" : ""}`,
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
