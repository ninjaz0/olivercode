import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { Skip } from "@olivercode/contracts";
import ignore, { type Ignore } from "ignore";
import { z } from "zod";
import { fileMode, isGit, native, retry, stat, validPath } from "./platform.ts";

export const Item = z.object({
  path: z.string().refine(validPath),
  mode: z.enum(["100644", "100755", "120000"]),
  oid: z.string().regex(/^[a-f0-9]{40}$/),
  binary: z.boolean(),
  permissions: z.int().min(0).max(0o777).optional(),
});
export type Item = z.infer<typeof Item>;
export const Snapshot = z.object({ id: z.uuid(), files: z.array(Item), skipped: z.array(Skip) });
export type Snapshot = z.infer<typeof Snapshot>;
type Rule = { prefix: string; matcher: Ignore };
const defaults = new Set([
  "node_modules",
  ".pnpm-store",
  ".cache",
  ".next",
  ".venv",
  "__pycache__",
  "dist",
  "coverage",
]);
export function blobId(data: Buffer) {
  return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
}
export function same(a?: Item, b?: Item) {
  return a?.oid === b?.oid && a?.mode === b?.mode;
}
export function blocked(skips: Skip[], path: string) {
  return skips.some((s) => s.path === "." || path === s.path || path.startsWith(`${s.path}/`));
}
async function bytes(path: string, max: number) {
  const before = await stat(path);
  if (!before?.isFile() || before.size > max || before.nlink > 1) throw new Error("not_regular");
  const file = await open(native(path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const check = await file.stat();
    if (check.dev !== before.dev || check.ino !== before.ino || check.size !== before.size)
      throw new Error("file_changed");
    const data = await file.readFile();
    const after = await file.stat();
    if (data.length !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error("file_changed");
    return data;
  } finally {
    await file.close();
  }
}
export async function inspect(path: string, name: string, max: number) {
  const info = await retry(() => stat(path));
  if (!info) return;
  if (!info.isFile() && !info.isSymbolicLink()) throw new Error("unsupported");
  if (info.size > max) throw new Error("too_large");
  if (info.nlink > 1) throw new Error("unsupported");
  const data = info.isSymbolicLink()
    ? await readlink(native(path), { encoding: "buffer" })
    : await retry(() => bytes(path, max));
  const mode = info.isSymbolicLink() ? "120000" : fileMode(info.mode);
  const item: Item = {
    path: name,
    mode,
    oid: blobId(data),
    permissions: info.mode & 0o777,
    binary: data.includes(0) || !Buffer.from(data.toString()).equals(data),
  };
  return { item, data };
}

export async function* scan(root: string, max: number, snapshot: Snapshot, links = true) {
  const skip = (path: string, reason: Skip["reason"]) => snapshot.skipped.push({ path, reason });
  async function* visit(
    prefix: string,
    parents: Rule[],
  ): AsyncGenerator<{ path: string; mode: string; data: Buffer }> {
    const dir = join(root, prefix);
    let names: string[];
    try {
      names = await readdir(native(dir));
    } catch {
      skip(prefix.slice(0, -1) || ".", "unreadable");
      return;
    }
    let rules = parents;
    if (names.includes(".gitignore")) {
      const file = join(dir, ".gitignore");
      try {
        if ((await stat(file))?.isFile()) {
          const patterns = await bytes(file, Math.max(max, 1024 * 1024));
          rules = [
            ...parents,
            {
              prefix,
              matcher: ignore({ ignorecase: process.platform === "win32" }).add(
                patterns.toString(),
              ),
            },
          ];
        }
      } catch {
        skip(prefix.slice(0, -1) || ".", "unreadable");
        return;
      }
    }
    for (const name of names.sort()) {
      const path = prefix + name;
      if (isGit(name) || defaults.has(name.toLowerCase())) {
        skip(path, "ignored");
        continue;
      }
      if (!validPath(path)) {
        skip(path, "unsafe_path");
        continue;
      }
      const local = join(dir, name);
      try {
        const info = await retry(() => stat(local));
        if (!info) {
          skip(path, "unreadable");
          continue;
        }
        if (info.isSymbolicLink() && !links) {
          skip(path, "unsupported");
          continue;
        }
        const directory = info.isDirectory() && !info.isSymbolicLink();
        let ignored = false;
        for (const rule of rules) {
          const test = rule.matcher.test(path.slice(rule.prefix.length) + (directory ? "/" : ""));
          if (test.ignored || test.unignored) ignored = test.ignored;
        }
        if (ignored) {
          skip(path, "ignored");
          continue;
        }
        if (directory) {
          yield* visit(`${path}/`, rules);
          continue;
        }
        const file = await inspect(local, path, max);
        if (!file) {
          skip(path, "unreadable");
          continue;
        }
        snapshot.files.push(file.item);
        yield { path, mode: file.item.mode, data: file.data };
      } catch (e) {
        const message = e instanceof Error ? e.message : "";
        skip(path, message === "too_large" || message === "unsupported" ? message : "unreadable");
      }
    }
  }
  yield* visit("", []);
}
