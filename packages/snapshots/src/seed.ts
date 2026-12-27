import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import ignore from "ignore";
import {
  canonical,
  code,
  host,
  keyForRoot,
  native,
  retry,
  stat,
  syncDir,
  validPath,
} from "./platform.ts";
import { defaults, inspect } from "./scan.ts";

export interface Seed {
  name: string;
  files: readonly { path: string; data: Uint8Array }[];
}

const key = (path: string) => path.normalize("NFC").toLowerCase();

export async function installSeed(
  root: string,
  seed: Seed,
  max: number,
  signal: AbortSignal,
  beforePublish: (dirs: string[]) => void,
) {
  const { name, files } = seed;
  if (!validPath(name, "win32") || name.includes("/") || !files.length)
    throw new Error("invalid_seed");
  const dir = join(root, name);
  const check = async () => {
    signal.throwIfAborted();
    if (keyForRoot(await canonical(root)) !== keyForRoot(root)) throw new Error("root_changed");
    if ((await readdir(native(root))).some((n) => key(n) === key(name)))
      throw new Error("seed_exists");
  };
  await check();
  const rules = ignore({ ignorecase: host.ignoreCase });
  const control = join(root, ".gitignore");
  if ((await stat(control))?.isFile()) {
    const contents = await inspect(control, ".gitignore", Math.max(max, 1024 * 1024));
    if (!contents || contents.item.mode === "120000") throw new Error("invalid_ignore");
    rules.add(contents.data.toString());
  }
  const directories = new Set<string>();
  const seen = new Set<string>();
  for (const file of files) {
    if (
      !validPath(file.path, "win32") ||
      !(file.data instanceof Uint8Array) ||
      file.data.byteLength > max
    )
      throw new Error("invalid_seed");
    const full = `${name}/${file.path}`;
    const parts = full.split("/");
    if (parts.some((p) => defaults.has(key(p)) || key(p) === ".gitignore") || rules.ignores(full))
      throw new Error("ignored_seed");
    if (seen.has(key(full))) throw new Error("duplicate_seed");
    seen.add(key(full));
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join("/"));
  }
  const stage = join(root, `.olivercode-seed-${randomUUID()}`);
  await mkdir(native(stage), { mode: 0o700 });
  try {
    for (const file of files) {
      signal.throwIfAborted();
      const local = join(stage, file.path);
      await mkdir(native(dirname(local)), { recursive: true, mode: 0o700 });
      if (keyForRoot(await canonical(dirname(local))) !== keyForRoot(dirname(local)))
        throw new Error("unsafe_seed");
      const handle = await open(native(local), "wx", 0o600);
      try {
        await handle.writeFile(file.data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDir(dirname(local));
    }
    await syncDir(stage);
    await check();
    beforePublish([...directories]);
    signal.throwIfAborted();
    await rename(native(stage), native(dir));
    await syncDir(root);
  } finally {
    if (keyForRoot(await canonical(root)) === keyForRoot(root))
      await rm(native(stage), { force: true, recursive: true, maxRetries: 3 });
  }
}

// Only empty directories created for the tool are candidates. Never remove
// user files or descend through a link that appeared after installation.
export async function removeEmptySeedDirs(root: string, dirs: string[]) {
  for (const path of [...dirs].sort((a, b) => b.length - a.length)) {
    if (!validPath(path) || keyForRoot(await canonical(root)) !== keyForRoot(root))
      throw new Error("unsafe_seed");
    let current = root;
    for (const part of path.split("/")) {
      current = join(current, part);
      const info = await stat(current);
      if (!info?.isDirectory() || info.isSymbolicLink()) {
        current = "";
        break;
      }
    }
    if (!current) continue;
    try {
      await retry(() => rmdir(native(current)));
      await syncDir(dirname(current));
    } catch (e) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(code(e) ?? "")) throw e;
    }
  }
}
