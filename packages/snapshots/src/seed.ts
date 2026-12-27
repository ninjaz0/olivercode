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

// Compare the complete tree, including empty/extra directories. A link,
// unreadable file or spelling collision is never evidence for reuse.
async function matches(
  root: string,
  files: ReadonlyMap<string, Uint8Array>,
  dirs: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const remaining = new Map(files);
  const folders = new Set(dirs);
  async function visit(dir: string, prefix: string): Promise<boolean> {
    signal.throwIfAborted();
    const info = await stat(dir);
    if (
      !info?.isDirectory() ||
      info.isSymbolicLink() ||
      keyForRoot(await canonical(dir)) !== keyForRoot(dir)
    )
      return false;
    for (const name of await readdir(native(dir))) {
      signal.throwIfAborted();
      const path = join(dir, name);
      const rel = prefix + name.normalize("NFC");
      if (folders.delete(rel)) {
        if (!(await visit(path, `${rel}/`))) return false;
      } else {
        const data = remaining.get(rel);
        if (!data) return false;
        const file = await stat(path);
        if (!file?.isFile() || file.nlink !== 1 || file.size !== data.byteLength) return false;
        const actual = await inspect(path, rel, data.byteLength);
        if (!actual || actual.item.mode === "120000" || !actual.data.equals(data)) return false;
        remaining.delete(rel);
      }
    }
    return true;
  }
  try {
    return (await visit(root, "")) && !remaining.size && !folders.size;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

export async function installSeed(
  root: string,
  seed: Seed,
  max: number,
  signal: AbortSignal,
  beforePublish: (dirs: string[]) => void,
) {
  const { name, files } = seed;
  if (
    !validPath(name, "win32") ||
    name.includes("/") ||
    !files.length ||
    defaults.has(key(name)) ||
    key(name) === ".gitignore" ||
    /[\r\n]/.test(name)
  )
    throw new Error("invalid_seed");
  const check = async () => {
    signal.throwIfAborted();
    if (keyForRoot(await canonical(root)) !== keyForRoot(root)) throw new Error("root_changed");
  };
  await check();
  const rules = ignore({ ignorecase: host.ignoreCase });
  const control = join(root, ".gitignore");
  if ((await stat(control))?.isFile()) {
    const contents = await inspect(control, ".gitignore", Math.max(max, 1024 * 1024));
    if (!contents || contents.item.mode === "120000") throw new Error("invalid_ignore");
    rules.add(contents.data.toString());
  }
  const dirs = new Set<string>();
  const contents = new Map<string, Uint8Array>();
  const seen = new Map<string, string>();
  for (const file of files) {
    if (
      !validPath(file.path, "win32") ||
      !(file.data instanceof Uint8Array) ||
      file.data.byteLength > max
    )
      throw new Error("invalid_seed");
    const parts = file.path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const rel = parts.slice(0, i).join("/");
      const component = key(parts[i - 1] ?? "");
      if (defaults.has(component) || component === ".gitignore") throw new Error("ignored_seed");
      const previous = seen.get(key(rel));
      if (
        previous !== undefined &&
        (i === parts.length || previous !== rel || !dirs.has(rel.normalize("NFC")))
      )
        throw new Error("duplicate_seed");
      seen.set(key(rel), rel);
      if (i < parts.length) dirs.add(rel.normalize("NFC"));
      else contents.set(rel.normalize("NFC"), file.data);
    }
  }
  const ignored = (folder: string) => files.some((file) => rules.ignores(`${folder}/${file.path}`));
  if (ignored(name)) throw new Error("ignored_seed");
  const names = await readdir(native(root));
  const occupied = new Set(names.map(key));
  const candidates: [number, string][] = [];
  for (const entry of names) {
    const normal = key(entry);
    const prefix = `${key(name)} `;
    const n =
      normal === key(name)
        ? 1
        : normal.startsWith(prefix)
          ? Number(normal.slice(prefix.length))
          : 0;
    if (
      (n === 1 && normal === key(name)) ||
      (Number.isSafeInteger(n) && n > 1 && normal === prefix + n)
    )
      candidates.push([n, entry]);
  }
  for (const [, entry] of candidates.sort(([a], [b]) => a - b)) {
    await check();
    if (!ignored(entry) && (await matches(join(root, entry), contents, dirs, signal))) return entry;
  }
  const choose = async () => {
    await check();
    for (const n of await readdir(native(root))) occupied.add(key(n));
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name} ${n}`;
      if (occupied.has(key(candidate)) || (await stat(join(root, candidate)))) continue;
      if (ignored(candidate)) throw new Error("ignored_seed");
      return candidate;
    }
  };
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
    const folder = await choose();
    beforePublish([folder, ...[...dirs].map((dir) => `${folder}/${dir}`)]);
    signal.throwIfAborted();
    await rename(native(stage), native(join(root, folder)));
    await syncDir(root);
    return folder;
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
