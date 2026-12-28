import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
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
  // The HTTPS helper may be a hard link to git-remote-http. Unpack the
  // pinned archive privately before selecting files, so tar resolves it.
  const root = join(stage, "extract");
  await mkdir(root);
  execFileSync(system("tar"), ["-xzf", archive], { cwd: root });
  const source = join(root, prefix);
  const bin = join(out, "bin"),
    helpers = join(out, "libexec", "git-core");
  await mkdir(bin, { recursive: true });
  await mkdir(helpers, { recursive: true });
  const exe = windows ? "git.exe" : "git";
  await copyFile(join(source, "bin", exe), join(bin, exe));
  for (const kind of ["http", "https"]) {
    const name = `git-remote-${kind}${windows ? ".exe" : ""}`;
    const file = ["libexec/git-core", "bin"]
      .map((dir) => join(source, dir, name))
      .find((path) => existsSync(path));
    if (!file) throw new Error(`Git 下载包缺少 ${name}，无法通过 HTTPS 传输。`);
    await copyFile(file, join(helpers, name));
  }
  // Keep the original layout for relocatable dylibs. Git for Windows uses
  // the bundled DLLs on its private PATH, with the native certificate store.
  for (const dir of ["bin", "lib", "libexec/git-core"]) {
    const at = join(source, dir);
    if (!existsSync(at)) continue;
    for (const name of await readdir(at)) {
      if (!/\.(?:dll|dylib)$/i.test(name)) continue;
      await mkdir(join(out, dir), { recursive: true });
      await copyFile(join(at, name), join(out, dir, name));
    }
  }
  if (windows) {
    await rename(join(source, "share", "licenses"), join(out, "licenses"));
    await rename(join(root, "LICENSE.txt"), join(out, "LICENSE.txt"));
  }
  for (const dir of [source, root]) {
    const ca = join(dir, "etc", "ssl", "certs", "ca-bundle.crt");
    if (existsSync(ca)) {
      await copyFile(ca, join(out, "ca-bundle.crt"));
      break;
    }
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
