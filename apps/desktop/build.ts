import { existsSync } from "node:fs";
import { chmod, copyFile, cp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "vite";
import { copySpeech } from "./local/speech.ts";

const root = import.meta.dirname;
const out = join(root, "dist");
// Sandboxed preloads cannot import ESM or require arbitrary packages.
for (const [name, entry, format] of [
  ["main", "src/main.ts", "cjs"],
  ["preload", "src/preload.ts", "cjs"],
  ["worker", "src/worker.ts", "es"],
  ["bridge", "../../packages/mcp/src/bridge.ts", "es"],
  ["fake", "../../packages/testing-agent/src/child.ts", "es"],
  ["probe", "src/probe.ts", "es"],
  ["maintenance", "../../packages/health/src/child.ts", "es"],
  ["speech", "../../packages/speech/src/child.ts", "es"],
  ["replace", "../../packages/files/src/replace.ts", "es"],
] as const) {
  await build({
    configFile: false,
    ssr: { noExternal: true, external: ["node-pty"] },
    build: {
      ssr: join(root, entry),
      target: "node24",
      emptyOutDir: name === "main",
      rolldownOptions: {
        external: ["electron", "node-pty"],
        output: {
          format,
          entryFileNames: name + (format === "cjs" ? ".cjs" : ".mjs"),
          codeSplitting: false,
        },
      },
    },
  });
}

if (process.platform === "win32") {
  const launcher = join(root, "../../packages/launcher/dist", process.arch, "oc-launch.exe");
  if (existsSync(launcher)) await copyFile(launcher, join(out, "oc-launch.exe"));
  else
    console.warn(
      "尚未编译 Windows 启动器，开发模式将使用 taskkill。请在仓库根目录运行 node packages/launcher/build.ts。",
    );
}
// node-pty locates its binaries relative to lib/utils.js. Preserve that layout
// for the host architecture, including ConPTY's helper executables on Windows.
const fromTerminal = createRequire(join(root, "../../packages/terminal/package.json"));
const pty = dirname(fromTerminal.resolve("node-pty/package.json"));
const target = join(out, "node_modules/node-pty");
const prebuilt = join("prebuilds", `${process.platform}-${process.arch}`);
const native = existsSync(join(pty, "build/Release/pty.node")) ? "build/Release" : prebuilt;
await cp(join(pty, "lib"), join(target, "lib"), {
  recursive: true,
  filter: (path) => !path.endsWith(".map"),
});
await copyFile(join(pty, "package.json"), join(target, "package.json"));
await copyFile(join(pty, "LICENSE"), join(target, "LICENSE"));
await cp(join(pty, native), join(target, native), {
  recursive: true,
  filter: (path) => !path.endsWith(".pdb") && !path.endsWith(".o"),
});
if (process.platform === "darwin") await chmod(join(target, native, "spawn-helper"), 0o755);
await copySpeech(out);
const phone = join(root, "../remote-web/dist");
if (existsSync(join(phone, "index.html"))) {
  await cp(phone, join(out, "remote-web"), { recursive: true, dereference: false });
} else {
  await build({
    root: join(root, "../../packages/remote/web"),
    configFile: false,
    build: { outDir: join(out, "remote-web"), target: "es2022", emptyOutDir: true },
  });
}
await cp(join(root, "../ui/dist"), join(out, "ui"), { recursive: true });
await cp(join(root, "../../tools"), join(out, "tools"), { recursive: true });
await cp(join(root, "adapters"), join(out, "adapters"), {
  recursive: true,
  filter: (path) => !path.endsWith("node_modules"),
});
await writeFile(
  join(out, "package.json"),
  JSON.stringify({ name: "olivercode", version: "0.1.0", main: "main.cjs" }),
);
