import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ServiceError, toolFolderName } from "@olivercode/contracts";
import { type Bundle, fromFolder, manifestFile, portable, regularDir, unsafe } from "./bundle.ts";

export const internal = ".oc-tools";
const cleanup = (path: string) => rm(path, { force: true, recursive: true, maxRetries: 3 });
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
export function checkId(id: string) {
  if (!uuid.test(id)) throw new ServiceError("not_found");
}
export async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
export async function ensure(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await regularDir(dir);
}

export async function atomicFile(target: string, data: Uint8Array | string) {
  const temp = join(dirname(target), `.octmp-${randomUUID()}`);
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600, flush: true });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true, maxRetries: 3 });
  }
}

export async function initialize(root: string) {
  await ensure(root);
  const storage = join(root, internal);
  await ensure(storage);
  for (const key of ["staging", "previous", "trash", "seeds"]) await ensure(join(storage, key));
  // A crash between the two renames leaves the old version here.
  const previous = join(storage, "previous");
  for (const name of await readdir(previous)) {
    portable(name);
    if (name === internal) throw unsafe();
    const old = join(previous, name);
    const target = join(root, name);
    if (await exists(target)) await cleanup(old);
    else await rename(old, target);
  }
  const staging = join(storage, "staging");
  for (const id of await readdir(staging)) if (uuid.test(id)) await cleanup(join(staging, id));
}

export async function install(
  root: string,
  name: string,
  files: Bundle,
  replace: boolean,
  seedName?: string,
) {
  const base = join(root, internal);
  const target = seedName ? join(base, "seeds", name) : join(root, name);
  const temp = join(base, "staging", randomUUID());
  const old = join(base, "previous", name);
  await mkdir(temp, { mode: 0o700 });
  try {
    for (const [path, bytes] of files) {
      if (seedName && path === manifestFile) continue;
      const file = join(temp, seedName ?? "", ...portable(path));
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, { flag: "wx", mode: 0o600, flush: true });
    }
    if (replace) {
      await regularDir(target);
      await rename(target, old);
    } else if (await exists(target)) throw new ServiceError("tool_exists");
    try {
      await rename(temp, target);
    } catch (e) {
      if (replace) await rename(old, target);
      throw e;
    }
    // The new folder is committed. Leftover backups can be removed on the next launch.
    if (replace) await cleanup(old).catch(() => {});
  } finally {
    await cleanup(temp);
  }
}

export function undoPath(root: string, undoId: string) {
  checkId(undoId);
  return join(root, internal, "trash", undoId);
}

export async function removeFolder(root: string, dir: string) {
  const undoId = randomUUID();
  const trash = undoPath(root, undoId);
  await mkdir(trash, { mode: 0o700 });
  try {
    await rename(dir, join(trash, basename(dir)));
    return { undoId };
  } catch (e) {
    await cleanup(trash);
    throw e;
  }
}

export async function restoreFolder(root: string, undoId: string) {
  const trash = undoPath(root, undoId);
  await regularDir(trash);
  const [name] = await readdir(trash);
  if (!name || name === internal) throw unsafe();
  portable(name);
  const target = join(root, name);
  if (await exists(target)) throw new ServiceError("tool_exists");
  const dir = join(trash, name);
  const files = await fromFolder(dir);
  return {
    name,
    files,
    async restore() {
      await rename(dir, target);
      await cleanup(trash).catch(() => {});
    },
  };
}

// Only this toolbox's completed private copies participate in startup recovery.
export async function listSeeds(userDir: string) {
  await regularDir(join(userDir, internal));
  const dir = join(userDir, internal, "seeds");
  await regularDir(dir);
  return (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && uuid.test(entry.name))
    .map((entry) => entry.name);
}

async function seedRoot(userDir: string, seedId: string) {
  checkId(seedId);
  let dir = userDir;
  for (const key of [internal, "seeds", seedId]) {
    dir = join(dir, key);
    await regularDir(dir);
  }
  return dir;
}

// The directory holds a private snapshot of exactly what prepare saw, even after a tool edit.
export async function resolveSeed(userDir: string, seedId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const base = await seedRoot(userDir, seedId);
  const [name] = await readdir(base);
  if (!name || toolFolderName(name) !== name.normalize("NFC")) throw unsafe();
  const dir = join(base, name);
  const contents = await fromFolder(dir, undefined, signal);
  signal?.throwIfAborted();
  const files = Array.from(contents, ([path, data]) => ({ path, data }));
  if (!files.length) throw unsafe();
  return { name, dir, files };
}

export async function releaseSeed(userDir: string, seedId: string) {
  await cleanup(await seedRoot(userDir, seedId));
}
