import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

async function info(path: string) {
  return lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
}
export async function storage(root: string) {
  let snapshotBytes = 0,
    databaseBytes = 0,
    oldestSnapshotAt: number | undefined;
  async function walk(dir: string) {
    const directory = await info(dir);
    if (!directory?.isDirectory() || directory.isSymbolicLink()) return;
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      const file = await info(path);
      if (!file || file.isSymbolicLink()) continue;
      if (file.isDirectory()) await walk(path);
      if (!file.isFile()) continue;
      snapshotBytes += file.size;
      if (/^[a-f0-9-]{36}\.json$/.test(name))
        oldestSnapshotAt = Math.min(oldestSnapshotAt ?? Infinity, Math.floor(file.mtimeMs));
    }
  }
  await walk(join(root, "snapshots"));
  for (const file of ["engine.sqlite", "engine.sqlite-wal", "engine.sqlite-shm"]) {
    const db = await info(join(root, file));
    if (db?.isFile()) databaseBytes += db.size;
  }
  return { type: "storage" as const, snapshotBytes, databaseBytes, oldestSnapshotAt };
}
