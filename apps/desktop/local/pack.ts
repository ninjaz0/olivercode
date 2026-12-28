import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { copyAdapters } from "./adapters.ts";
import { installGit, target } from "./git.ts";
import { icons } from "./icons.ts";
import { macApp, windowsApp } from "./platform.ts";
import { speechLicenses } from "./speech.ts";

const platform = target();
const mac = platform !== "windows-x64";
const desktop = dirname(import.meta.dirname);
const dist = join(desktop, "dist");
if (!mac && !existsSync(join(dist, "oc-launch.exe"))) {
  throw new Error(
    "缺少 Windows 启动器。请安装 MSVC 和 Windows SDK，在仓库根目录运行 node packages/launcher/build.ts 后重新打包。",
  );
}
const release = resolve(desktop, "../../release");
const executable: string = createRequire(import.meta.url)("electron");
const electron = mac ? resolve(executable, "../../../..") : dirname(executable);
const name = mac ? "OliverCode.app" : "OliverCode";
const destination = join(release, name);
const previous = `${destination}.previous`;
const resourcesDir = mac ? "Contents/Resources" : "resources";
const { version } = JSON.parse(await readFile(join(dist, "package.json"), "utf8")) as {
  version: string;
};

await mkdir(release, { recursive: true });
// Only replace our own output. Never recursively remove an unrelated folder.
if (existsSync(previous) && !existsSync(destination)) await rename(previous, destination);
if (existsSync(previous)) throw new Error(`请检查上一次生成的应用备份 ${previous}`);
if (existsSync(destination)) {
  const old = JSON.parse(
    await readFile(join(destination, resourcesDir, "app/package.json"), "utf8"),
  );
  if (old.name !== "olivercode" || old.main !== "main.cjs") throw new Error("输出目录已有其他应用");
}
const stage = await mkdtemp(join(release, ".build-"));
try {
  const out = join(stage, name);
  const { icns, ico } = icons();
  const resources = mac
    ? await macApp(electron, out, version, icns)
    : await windowsApp(electron, out, version, ico);
  await rm(join(resources, "default_app.asar"));
  const app = join(resources, "app");
  await cp(dist, app, { recursive: true, filter: (path) => path !== join(dist, "adapters") });
  // Check the shipped file, not just pnpm's lock entry. A stale installation
  // must never ship without the Windows ConPTY output-drain fix.
  const agent = await readFile(join(app, "node_modules/node-pty/lib/windowsPtyAgent.js"), "utf8");
  const digest = createHash("sha256").update(agent.replaceAll("\r\n", "\n")).digest("hex");
  if (digest !== "f46c6b7a553b2b7face7154b9651c303bc47cc5dcea9f7d31316d3383cdf8be4")
    throw new Error("node-pty 1.1.0 缺少 ConPTY 补丁，请按锁文件重新安装依赖。");
  await copyAdapters(join(dist, "adapters"), join(app, "adapters"));
  await speechLicenses(stage, join(release, ".cache", "speech"), app);
  const git = join(app, "git");
  await installGit(stage, join(release, ".cache"), git, platform);
  const report = execFileSync(join(git, "bin", mac ? "git" : "git.exe"), ["--version"], {
    cwd: stage,
    encoding: "utf8",
    env: {
      HOME: stage,
      USERPROFILE: stage,
      SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: mac ? "/dev/null" : "NUL",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  if (!report.startsWith("git version 2.56.1")) throw new Error("Git 版本不符");
  for (const [ext, icon] of [
    ["icns", icns],
    ["ico", ico],
  ] as const) {
    const file = `OliverCode.${ext}`;
    await writeFile(join(stage, file), icon);
    await rename(join(stage, file), join(release, file));
  }
  const replacing = existsSync(destination);
  if (replacing) await rename(destination, previous);
  try {
    await rename(out, destination);
  } catch (error) {
    if (replacing) await rename(previous, destination);
    throw error;
  }
  if (replacing) await rm(previous, { recursive: true, force: true, maxRetries: 3 });
  console.log(report.trim(), destination);
} finally {
  await rm(stage, { recursive: true, force: true, maxRetries: 3 });
}
