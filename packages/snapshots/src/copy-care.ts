import { createHash } from "node:crypto";
import fs, { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type CopyInfo, type CopyRestore, ProjectAdvice } from "@olivercode/contracts";
import { type CopyLocation, checkContainer, copyGitChanged, verifyCopy } from "./copy.ts";
import {
  atomicJson,
  canonical,
  host,
  keyForRoot,
  native,
  prepareDataDir,
  retry,
  stat,
  syncDir,
  validPath,
} from "./platform.ts";
import { fingerprint, inspect, type Snapshot, same, scan } from "./scan.ts";
import { identity, Repository } from "./worktree.ts";

// A crashed creation has no baseline. Only reclaim a verified subset of
// the original project, even if the incomplete folder has our owner token.
export async function approveIncomplete(location: CopyLocation, git: string, max: number) {
  await verifyCopy(location, git);
  const { projectDir, workDir } = location;
  const source = await new Repository(git, projectDir).describe();
  const partial: Snapshot = { id: location.token, files: [], directories: [], skipped: [] };
  for await (const _ of scan(workDir, max, partial, !host.windows, {
    include: source?.paths,
    localLinksOnly: true,
  })) {
  }
  if (partial.skipped.some((s) => s.path !== ".git" || !location.tree))
    throw new Error("unsaved_copy");
  for (const path of partial.directories ?? []) await identity(join(projectDir, path));
  for (const item of partial.files) {
    const original = join(projectDir, item.path);
    await identity(dirname(original));
    const existing = await inspect(original, item.path, max);
    if (!existing || !same(existing.item, item)) throw new Error("unsaved_copy");
  }
  location.approved = partial.files.map((item) => [item.path, item.stamp ?? ""]);
  location.approvedDirs = partial.directories;
}

export async function readAdvice(root: string) {
  try {
    const path = join(root, "olivercode.json");
    if (keyForRoot(await canonical(root)) !== keyForRoot(root)) return;
    const info = await lstat(native(path), { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size > 16384n) return;
    const file = await inspect(path, "olivercode.json", 16384, info);
    if (!file || file.item.binary) return;
    return ProjectAdvice.parse(JSON.parse(file.data.toString()));
  } catch {
    // Unreadable and invalid suggestions have no effect on user settings.
  }
}

type Found = { cause: CopyRestore["cause"]; path: string; move?: "directory" | "container" };
async function moved(
  location: CopyLocation,
  git: string,
  parent: string,
  kind: "directory" | "container",
): Promise<Found | undefined> {
  for (const entry of await readdir(native(parent), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !validPath(entry.name)) continue;
    const candidate = join(parent, entry.name);
    try {
      if (
        (await identity(candidate)) !==
        (kind === "directory" ? location.directoryId : location.containerId)
      )
        continue;
      const path = kind === "directory" ? candidate : join(candidate, basename(location.workDir));
      await checkContainer({ ...location, workDir: path });
      if ((await identity(path)) !== location.directoryId) continue;
      if (location.tree)
        await new Repository(git, location.projectDir).verify(
          location.tree,
          location.workDir,
          false,
          path,
        );
      return { cause: "moved", path, move: kind };
    } catch {
      /* An unrelated sibling may not be accessible. */
    }
  }
}
export async function locateCopy(
  location: CopyLocation,
  git: string,
  removed: boolean,
): Promise<Found> {
  const path = location.workDir;
  if (removed) return { cause: "removed", path };
  const container = dirname(path);
  const root = dirname(container);
  try {
    const storage = await identity(root);
    if (location.storageId && storage !== location.storageId) return { cause: "offline", path };
  } catch {
    return { cause: "offline", path };
  }
  try {
    if (!(await stat(container)))
      return (await moved(location, git, root, "container")) ?? { cause: "lost", path };
    await checkContainer(location);
    if (!(await stat(path)))
      return (await moved(location, git, container, "directory")) ?? { cause: "lost", path };
    await verifyCopy(location, git);
    return { cause: "found", path };
  } catch {
    return { cause: "changed", path };
  }
}

export async function reconnectCopy(location: CopyLocation, git: string, from: string) {
  const found = await locateCopy(location, git, false);
  if (found.cause === "moved" && found.path === from) {
    const parent =
      found.move === "directory" ? dirname(location.workDir) : dirname(dirname(location.workDir));
    const dest = found.move === "directory" ? location.workDir : dirname(location.workDir);
    const source = found.move === "directory" ? from : dirname(from);
    if (
      (await identity(parent)) !==
        (found.move === "directory" ? location.containerId : location.storageId) ||
      (await identity(source)) !==
        (found.move === "directory" ? location.directoryId : location.containerId) ||
      (await stat(dest))
    )
      throw new Error("source_changed");
    await rename(native(source), native(dest));
    await syncDir(parent);
  }
  await verifyCopy(location, git);
}

// A missing copy is rebuilt into a fresh, exclusively created folder. Never fill
// a hole in a foreign checkout, even if a branch happens to have the same name.
export async function startRebuild(location: CopyLocation, checkpoint: () => void) {
  const container = dirname(location.workDir);
  const root = dirname(container);
  if (keyForRoot(await prepareDataDir(root, location.projectDir)) !== keyForRoot(root))
    throw new Error("unsafe_parent");
  if (!location.containerId) {
    location.storageId = await identity(root);
    await mkdir(native(container), { mode: 0o700 });
    location.containerId = await identity(container);
    await atomicJson(join(container, ".olivercode"), location.token);
    checkpoint();
  }
  await checkContainer(location);
  if (!location.directoryId) {
    await mkdir(native(location.workDir), { mode: 0o700 });
    location.directoryId = await identity(location.workDir);
    await syncDir(container);
    checkpoint();
  }
  return identity(location.workDir).then((id) => {
    if (id !== location.directoryId) throw new Error("invalid_copy");
  });
}

const tag = "Signature: 8a477f597d28d172789f06886806bc55";
type CacheFile = { path: string; stamp: string; bytes: number; oid: string };
const cacheRoots = [".cache", "node_modules/.cache", ".next/cache", "dist", "coverage"];
async function cacheFile(root: string, path: string) {
  const local = join(root, path);
  if (
    !validPath(path) ||
    keyForRoot(await canonical(dirname(local))) !== keyForRoot(dirname(local))
  )
    throw new Error("unsafe_parent");
  const meta = await lstat(native(local), { bigint: true });
  if (!meta.isFile() || meta.nlink !== 1n || meta.size > 16777216n) throw new Error("unsupported");
  const file = await inspect(local, path, 16777216, meta);
  if (!file) throw new Error("source_changed");
  return {
    stamp: fingerprint(meta),
    bytes: Number(meta.size),
    oid: file.item.oid,
    data: file.data,
  };
}
async function tagged(root: string, dir: string) {
  const marker = await cacheFile(root, `${dir}/CACHEDIR.TAG`);
  if (!marker.data.subarray(0, tag.length).equals(Buffer.from(tag))) throw new Error("unsupported");
  return marker.stamp;
}
// Narrow opt-in subset. A directory name or a marker alone is insufficient.
// Also require a second byte-identical file in the original project.
export async function copyCache(
  location: CopyLocation & { include?: string[] },
  git: string,
  remove?: { version: string; guard: () => void },
): Promise<CopyInfo["cache"]> {
  const { workDir, projectDir } = location;
  await verifyCopy(location, git);
  if (await copyGitChanged(location, git)) {
    if (remove) throw new Error("unsaved_copy");
    return;
  }
  const files: CacheFile[] = [];
  const tracked = new Set(location.include?.map((path) => path.normalize("NFC").toLowerCase()));
  const markers = new Map<string, string>();
  async function visit(dir: string) {
    if (files.length >= 500) return;
    const local = join(workDir, dir);
    if ((await identity(local)).split(":")[0] !== location.directoryId?.split(":")[0]) return;
    for (const name of (await readdir(native(local))).sort()) {
      if (files.length >= 500) break;
      const path = `${dir}/${name}`;
      if (
        tracked.has(path.normalize("NFC").toLowerCase()) ||
        !validPath(path) ||
        name.startsWith(".") ||
        name === "CACHEDIR.TAG"
      )
        continue;
      const info = await stat(join(workDir, path));
      if (info?.isDirectory() && !info.isSymbolicLink()) await visit(path);
      else if (info?.isFile() && info.nlink === 1 && (!host.windows || info.mode & 0o200)) {
        try {
          const local = await cacheFile(workDir, path);
          const source = await cacheFile(projectDir, path);
          if (source.data.equals(local.data))
            files.push({ path, stamp: local.stamp, bytes: local.bytes, oid: local.oid });
        } catch {
          /* No verified duplicate, keep it. */
        }
      }
    }
  }
  for (const dir of cacheRoots) {
    try {
      markers.set(dir, await tagged(workDir, dir));
      await visit(dir);
    } catch {
      /* A broken or inaccessible marker never authorizes deletion. */
    }
  }
  if (!files.length) {
    if (remove) throw new Error("source_changed");
    return;
  }
  const version = createHash("sha256")
    .update(JSON.stringify([location.token, [...markers], files]))
    .digest("hex");
  if (remove) {
    if (version !== remove.version) throw new Error("source_changed");
    for (const file of files)
      await retry(async () => {
        await verifyCopy(location, git);
        const dir = cacheRoots.find((d) => file.path.startsWith(`${d}/`));
        if (!dir || (await tagged(workDir, dir)) !== markers.get(dir))
          throw new Error("source_changed");
        const source = await cacheFile(projectDir, file.path);
        const target = await cacheFile(workDir, file.path);
        if (
          target.stamp !== file.stamp ||
          target.oid !== file.oid ||
          !target.data.equals(source.data)
        )
          throw new Error("source_changed");
        const path = join(workDir, file.path);
        if (keyForRoot(await canonical(dirname(path))) !== keyForRoot(dirname(path)))
          throw new Error("unsafe_parent");
        remove.guard();
        await fs.unlink(native(path));
        await syncDir(dirname(path));
      });
  }
  return {
    version,
    files: files.map((f) => f.path),
    bytes: files.reduce((n, f) => n + f.bytes, 0),
  };
}
