import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { directory, prefix } from "./directory.ts";
import type { SystemInfo } from "./programs.ts";
import { distributions, pins, previousPins, registry } from "./registry.ts";
import { abortable, type Downloader } from "./runtime.ts";

export { prefix };
export function platformKey(system: SystemInfo) {
  const os = system.platform === "win32" ? "windows" : system.platform;
  return (
    os +
    "-" +
    (process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch)
  );
}
export function catalog(system: SystemInfo, source: "registry" | "vendors", query = "") {
  return directory(platformKey(system), source, query);
}
export function registryPlan(
  system: SystemInfo,
  agentId: string,
  selected?: { version?: string; path?: string },
) {
  const platform = platformKey(system);
  // A previous install stores the checksum in its directory name. Only a
  // reviewed platform pin can match it. Callers also verify path and contents.
  const versions = distributions(agentId.slice(prefix.length), platform);
  const sha = selected?.path ? basename(dirname(selected.path)) : undefined;
  const pin =
    (agentId.startsWith(prefix) &&
      versions.find(
        (p) => (!selected?.version || p.version === selected.version) && (!sha || p.sha256 === sha),
      )) ||
    undefined;
  const item = registry.find((i) => i.id === pin?.id);
  if (!pin || !item || !/^https:\/\//.test(pin.source) || !/^[a-f0-9]{64}$/.test(pin.sha256))
    throw new ServiceError("no_installer");
  return {
    name: item.name,
    version: pin.version,
    registryVersions: versions.map((v) => v.version),
    source: pin.source,
    platform,
    integrity: pin.sha256,
    command: `下载并核对 SHA-256，保存为 ${pin.file}`,
    launch: [pin.file, ...pin.args].join(" "),
    pin,
  };
}
type Plan = ReturnType<typeof registryPlan>;
const limit = 256 * 1024 * 1024;
export async function verifyFile(path: string, plan: Pick<Plan, "integrity">) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit || (await realpath(path)) !== path)
    throw new ServiceError("verify_failed");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== plan.integrity) throw new ServiceError("verify_failed");
}

export async function registryPath(dataDir: string, plan: Plan, create = false) {
  const dir = join(await realpath(dataDir), "registry");
  const folder = join(dir, plan.integrity);
  for (const path of [dir, folder]) {
    if (create)
      await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
      throw new ServiceError("unsafe_path");
  }
  return join(folder, plan.pin.file);
}

export async function downloadBinary(
  { url, progress, signal }: Parameters<Downloader>[0],
  request = fetch,
) {
  if (![...pins, ...previousPins].some((p) => p.source === url))
    throw new ServiceError("download_failed");
  const init = { signal, credentials: "omit", redirect: "manual" } as const;
  let response = await request(url, init);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    // GitHub issues a short-lived CDN URL. Never store it or send it as progress.
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new ServiceError("download_failed");
    const target = new URL(location, url);
    if (
      new URL(url).origin !== "https://github.com" ||
      target.origin !== "https://release-assets.githubusercontent.com" ||
      target.username ||
      target.password
    )
      throw new ServiceError("download_failed");
    response = await request(target, init);
  }
  const length = Number(response.headers.get("content-length"));
  if (response.status !== 200 || !response.body || length > limit) {
    await response.body?.cancel();
    throw new ServiceError("download_failed");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new ServiceError("download_failed");
    chunks.push(chunk);
    if (length > 0) progress(Math.min(99, Math.floor((100 * size) / length)));
  }
  if (length > 0 && length !== size && !response.headers.has("content-encoding"))
    throw new ServiceError("download_failed");
  return Buffer.concat(chunks);
}
export async function installBinary(
  dir: string,
  plan: Plan,
  download: Downloader,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const bytes = await abortable(signal, () => download({ url: plan.source, progress, signal }));
  if (
    !bytes.length ||
    bytes.length > limit ||
    createHash("sha256").update(bytes).digest("hex") !== plan.integrity
  )
    throw new ServiceError("verify_failed");
  const path = await registryPath(dir, plan, true);
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    const f = await open(tmp, "wx", 0o700);
    try {
      await f.writeFile(bytes, { signal });
      await f.sync();
    } finally {
      await f.close();
    }
    signal.throwIfAborted();
    await rename(tmp, path);
    await verifyFile(path, plan);
    return path;
  } finally {
    await rm(tmp, { force: true });
  }
}
