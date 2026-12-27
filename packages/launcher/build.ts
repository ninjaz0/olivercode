import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const tools =
  "请先安装 Visual Studio Build Tools 的「使用 C++ 的桌面开发」组件和 Windows SDK，再运行 node packages/launcher/build.ts。";
if (process.platform !== "win32") throw new Error("请在 Windows 上编译启动器。");
const find = join(
  process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
  "Microsoft Visual Studio/Installer/vswhere.exe",
);
if (!existsSync(find)) throw new Error(tools);
function locate(arch: string) {
  return execFileSync(
    find,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      `Microsoft.VisualStudio.Component.VC.Tools.${arch === "arm64" ? "ARM64" : "x86.x64"}`,
      "-property",
      "installationPath",
      "-utf8",
    ],
    { encoding: "utf8" },
  ).trim();
}
function build(arch: "x64" | "arm64", optional = false) {
  const vs = locate(arch);
  if (!vs && optional) {
    console.log("本机没有 MSVC ARM64 交叉编译组件，仅生成 x64 启动器。");
    return;
  }
  if (!vs) throw new Error(tools);
  const init = join(vs, "VC/Auxiliary/Build/vcvarsall.bat");
  const cwd = join(import.meta.dirname, "dist", arch);
  mkdirSync(cwd, { recursive: true });
  const binary = join(cwd, "oc-launch.exe");
  rmSync(binary, { force: true });
  const target = arch === "arm64" ? "amd64_arm64" : "amd64";
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32/cmd.exe");
  const compile =
    "cl.exe /nologo /O1 /MT /utf-8 /W4 /WX /Fe:oc-launch.exe ..\\..\\launch.c ..\\..\\browser.c /link /OPT:REF /OPT:ICF" +
    // A stand-in browser for the tests. The packaging script copies oc-launch.exe only.
    (arch === process.arch && process.argv.includes("--test")
      ? " && cl.exe /nologo /O1 /MT /utf-8 /W4 /WX /Fe:browser-test.exe ..\\..\\test\\browser.c"
      : "");
  const probe =
    arch === "x64" && process.argv.includes("--probe")
      ? " && cl.exe /nologo /O1 /MT /utf-8 /Fe:membership.exe ..\\..\\test\\membership.c && cl.exe /nologo /O1 /MT /utf-8 /Fe:outer.exe ..\\..\\launch.c ..\\..\\test\\outer.c"
      : "";
  const result = spawnSync(
    shell,
    ["/d", "/s", "/c", `"call "${init}" ${target} >nul && ${compile}${probe}"`],
    {
      cwd,
      windowsVerbatimArguments: true,
      stdio: "inherit",
    },
  );
  if (result.status !== 0) throw new Error(tools);
  const pe = readFileSync(binary);
  if (pe.readUInt16LE(pe.readUInt32LE(60) + 4) !== (arch === "arm64" ? 0xaa64 : 0x8664))
    throw new Error("启动器的处理器架构不对。");
  console.log(`oc-launch.exe ${arch} ${pe.length} bytes`);
}
if (process.arch !== "x64" && process.arch !== "arm64")
  throw new Error("Windows 启动器需要 x64 或 arm64。");
build(process.arch);
if (process.arch === "x64" && process.argv.includes("--arm64")) build("arm64", true);
