import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { folderId } from "./condition.ts";

const marker = z.strictObject({
  name: z.string().min(1),
  id: z.string().min(1),
  created: z.int().nonnegative(),
});
// Only the private registry identifies app-created folders. Never guess from a
// name or delete a tree. rmdir also fails if another writer raced the scan.
export function scratchFolders(root: string, registry: string, now = Date.now) {
  return {
    async record(dir: string) {
      if (dirname(dir) !== root) throw new Error("outside_scratch");
      const stored = { name: basename(dir), id: await folderId(dir), created: now() };
      await mkdir(registry, { recursive: true, mode: 0o700 });
      await writeFile(join(registry, `${randomUUID()}.json`), JSON.stringify(stored), {
        mode: 0o600,
        flag: "wx",
      });
    },
    async clean(
      days: 0 | 7 | 30,
      used: ReadonlySet<string>,
      release: (dir: string) => Promise<void>,
    ) {
      if (!days) return;
      const cutoff = now() - days * 86400000;
      const files = await readdir(registry).catch(() => []);
      for (const file of files) {
        if (!/^[0-9a-f-]{36}\.json$/.test(file)) continue;
        const path = join(registry, file);
        try {
          const stat = await lstat(path);
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) continue;
          const m = marker.parse(JSON.parse(await readFile(path, "utf8")));
          const dir = join(root, m.name);
          if (
            dirname(dir) !== root ||
            basename(dir) !== m.name ||
            m.created > cutoff ||
            used.has(dir)
          )
            continue;
          const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (info) {
            if (
              !info.isDirectory() ||
              info.mtimeMs > cutoff ||
              (await folderId(dir)) !== m.id ||
              (await readdir(dir)).length
            )
              continue;
            await release(dir);
            if ((await folderId(dir)) !== m.id) continue;
            await rmdir(dir);
          }
          await unlink(path);
        } catch {
          // Keep the marker for a later startup. An unreadable marker, a moved
          // folder, or a failed trust revocation must never authorize deletion.
        }
      }
    },
  };
}
