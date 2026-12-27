// The 1.1.0 macOS prebuild can arrive with mode 0644. Replace the local copy
// instead of chmod'ing a hard link into pnpm's store.
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "darwin") {
  const dir = dirname(fileURLToPath(import.meta.resolve("node-pty/package.json")));
  const path = join(dir, "prebuilds", `darwin-${process.arch}`, "spawn-helper");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() && !(stat.mode & 0o100)) {
    const tmp = `${path}-${randomUUID()}`;
    try {
      copyFileSync(path, tmp);
      chmodSync(tmp, 0o755);
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
