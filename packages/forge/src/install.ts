import { createHash, randomUUID } from "node:crypto";
import {
  access,
  constants,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { unzipSync } from "fflate";
import { fail } from "./safety.ts";

export const release = "2.85.0";
const root = `https://github.com/cli/cli/releases/download/v${release}/`;
const windows = process.platform === "win32";
const filename = windows ? "gh.exe" : "gh";
const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export function artifact(platform = process.platform, arch = process.arch) {
  if ((platform !== "win32" && platform !== "darwin") || (arch !== "arm64" && arch !== "x64"))
    fail("unsupported_platform");
  const name = `gh_${release}_${platform === "win32" ? "windows" : "macOS"}_${arch === "x64" ? "amd64" : arch}.zip`;
  return { name, url: root + name, release };
}
const within = (base: string, path: string) => {
  const rel = relative(base, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};
export async function trusted(
  dir: string,
  projects: Iterable<string>,
  env: NodeJS.ProcessEnv,
  tool = "gh",
  home?: string,
) {
  const bundled = join(dir, `cli-${release}`);
  const candidates = windows
    ? [join(env.ProgramFiles ?? "C:\\Program Files", tool === "gh" ? "GitHub CLI" : tool)]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  if (tool !== "gh" && home && isAbsolute(home)) {
    if (windows) {
      const programs = join(home, "AppData", "Local", "Programs");
      candidates.push(join(programs, tool), join(programs, tool, "bin"));
      if (tool === "glab")
        candidates.push(join(env.ProgramFiles ?? "C:\\Program Files", "GitLab CLI"));
    } else candidates.push(join(home, ".local", "bin"));
  }
  for (const folder of tool === "gh" ? [...candidates, bundled] : candidates) {
    try {
      const path = await realpath(
        join(folder, tool === "gh" ? filename : tool + (windows ? ".exe" : "")),
      );
      if (!isAbsolute(path) || [...projects].some((x) => within(x, path))) continue;
      if (
        !within(folder, path) &&
        !(
          !windows &&
          folder.endsWith("/bin") &&
          within(join(dirname(folder), "Cellar", tool), path)
        )
      )
        continue;
      const info = await lstat(path);
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        (!windows && ((info.mode & 0o022) !== 0 || ![0, process.getuid?.()].includes(info.uid)))
      )
        continue;
      await access(path, constants.X_OK);
      if (
        folder === bundled &&
        sum(await readFile(path)) !== (await readFile(join(folder, "sha256"), "utf8"))
      )
        continue;
      return path;
    } catch {
      /* Try another known installation. */
    }
  }
}
export type Download = (url: string, max: number, signal: AbortSignal) => Promise<Buffer>;
export const download: Download = async (url, max, signal) => {
  const request = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  for (let i = 0; i < 4; i++) {
    const u = new URL(url);
    if (
      ![
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
      ].includes(u.hostname) ||
      u.protocol !== "https:" ||
      u.port ||
      u.username ||
      u.password
    )
      fail("invalid_download");
    const response = await fetch(u, { signal: request, credentials: "omit", redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      url = new URL(response.headers.get("location") ?? fail("invalid_download"), url).href;
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > max)
      fail("invalid_download");
    const chunks: Buffer[] = [];
    let bytes = 0;
    const stream = response.body.getReader();
    try {
      for (;;) {
        const { value, done } = await stream.read();
        if (done) break;
        bytes += value.length;
        if (bytes > max) fail("invalid_download");
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      await stream.cancel();
    }
  }
  fail("invalid_download");
};
export function unpack(zip: Buffer, name: string, manifest: string) {
  const digests = manifest
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((x) => x.length === 2 && x[1] === name);
  if (digests.length !== 1 || digests[0]?.[0] !== sum(zip)) fail("bad_checksum");
  let count = 0;
  const files = unzipSync(zip, {
    filter: (f) => {
      if (!/^(?:[^/]+\/)?bin\/gh(?:\.exe)?$|^gh\.exe$/.test(f.name)) return false;
      if (++count !== 1 || f.originalSize > 160 * 1024 * 1024) fail("invalid_download");
      return true;
    },
  });
  const bin = Object.values(files)[0];
  if (!bin?.length) fail("invalid_download");
  return Buffer.from(bin);
}
export async function install(dir: string, signal: AbortSignal, load: Download = download) {
  const { url, name } = artifact();
  const manifest = await load(`${root}gh_${release}_checksums.txt`, 128 * 1024, signal);
  const zip = await load(url, 64 * 1024 * 1024, signal);
  const bin = unpack(zip, name, manifest.toString());
  signal.throwIfAborted();
  const stage = join(dir, randomUUID());
  await mkdir(stage, { mode: 0o700 });
  try {
    await writeFile(join(stage, filename), bin, { mode: 0o700, flag: "wx", flush: true });
    await writeFile(join(stage, "sha256"), sum(bin), { flag: "wx", flush: true });
    signal.throwIfAborted();
    await rename(stage, join(dir, `cli-${release}`));
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
