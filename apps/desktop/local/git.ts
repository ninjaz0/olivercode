import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const tag = "v2.56.1-1";
const release = `https://github.com/desktop/dugite-native/releases/download/${tag}/`;
const digests = {
  "macOS-arm64": "50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a",
  "macOS-x64": "4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4",
  "windows-x64": "1f5d4b9bea63233fdf76edd66b5b9555da12e5ca6769fc5bed2937a7d9bd4725",
};
type Target = keyof typeof digests;
export function target(): Target {
  if (process.platform === "darwin" && (process.arch === "x64" || process.arch === "arm64"))
    return process.arch === "arm64" ? "macOS-arm64" : "macOS-x64";
  if (process.platform === "win32" && process.arch === "x64") return "windows-x64";
  throw new Error("本地应用支持 Mac arm64、Mac x64 和 Windows x64。");
}

function system(name: string) {
  return process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`)
    : join("/usr/bin", name);
}
export function verified(bytes: Buffer, platform: Target) {
  return createHash("sha256").update(bytes).digest("hex") === digests[platform];
}

// All three archives are pinned. Only verified bytes from a private staging
// directory reach tar, including on a cache hit.
export async function installGit(stage: string, cache: string, out: string, platform: Target) {
  const file = `dugite-native-v2.56.1-43cd244-${platform}.tar.gz`;
  const archive = join(stage, file);
  const saved = join(cache, file);
  await mkdir(cache, { recursive: true });
  if (existsSync(saved)) await copyFile(saved, archive);
  if (!existsSync(archive) || !verified(await readFile(archive), platform)) {
    execFileSync(
      system("curl"),
      [
        "-q",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "-fsSL",
        "--retry",
        "2",
        "--max-time",
        "180",
        "--output",
        archive,
        release + file,
      ],
      { stdio: "inherit" },
    );
    if (!verified(await readFile(archive), platform))
      throw new Error("Git 下载包 SHA-256 不匹配。");
    await copyFile(archive, `${archive}.cache`);
    await rename(`${archive}.cache`, saved);
  }

  const windows = platform === "windows-x64";
  const prefix = windows ? "ucrt64/" : "";
  const binaries = windows
    ? ["git.exe", "libiconv-2.dll", "libintl-8.dll", "libpcre2-8-0.dll", "zlib1.dll"]
    : ["git"];
  const files = binaries.map((name) => `./${prefix}bin/${name}`);
  if (windows) {
    files.push("./LICENSE.txt");
    for (const lib of ["libiconv", "gettext-runtime", "pcre2", "zlib"])
      files.push(`./ucrt64/share/licenses/${lib}/`);
  }
  const root = join(stage, "extract");
  await mkdir(root);
  execFileSync(system("tar"), ["-xzf", archive, ...files], { cwd: root });
  await mkdir(out, { recursive: true });
  await rename(join(root, prefix, "bin"), join(out, "bin"));
  if (windows) {
    await rename(join(root, "ucrt64", "share", "licenses"), join(out, "licenses"));
    await rename(join(root, "LICENSE.txt"), join(out, "LICENSE.txt"));
  }
  await cp(join(import.meta.dirname, "Git-COPYING.txt"), join(out, "COPYING"));
  await writeFile(
    join(out, "SOURCE.txt"),
    [
      release + file,
      `SHA-256 ${digests[platform]}`,
      windows
        ? "https://github.com/git-for-windows/git/tree/v2.56.1.windows.1"
        : "https://github.com/git/git/tree/v2.56.1",
      "",
    ].join("\n"),
  );
}
