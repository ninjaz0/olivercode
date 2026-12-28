import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldIO } from "node:timers/promises";
import { Skip, type SnapshotProgress } from "@olivercode/contracts";
import ignore, { type Ignore } from "ignore";
import { z } from "zod";
import {
  canonical,
  fileMode,
  host,
  isGit,
  keyForRoot,
  localLink,
  native,
  retry,
  validPath,
} from "./platform.ts";

export const Item = z.object({
  path: z.string().refine(validPath),
  mode: z.enum(["100644", "100755", "120000"]),
  oid: z.string().regex(/^[a-f0-9]{40}$/),
  binary: z.boolean(),
  permissions: z.int().min(0).max(0o777).optional(),
  stamp: z.string().optional(),
  sampled: z.number().optional(),
});
export type Item = z.infer<typeof Item>;
export const Snapshot = z.object({
  id: z.uuid(),
  files: z.array(Item),
  skipped: z.array(Skip),
  directories: z.array(z.string().refine(validPath)).optional(),
});
export type Snapshot = z.infer<typeof Snapshot>;
export interface CaptureOptions {
  signal?: AbortSignal;
  onProgress?: (progress: SnapshotProgress) => void;
  phase?: SnapshotProgress["phase"];
  include?: ReadonlySet<string>;
  exclude?: string;
  omit?: ReadonlySet<string>;
  localLinksOnly?: boolean;
  onDirectory?: (path: string) => void;
}
export type Payload = { oid: string; path: string; mode: string; data: Buffer };
type Rule = { prefix: string; matcher: Ignore };
export const defaults = new Set([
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
  return (
    a?.oid === b?.oid &&
    a?.mode === b?.mode &&
    (!host.posixMode || a?.permissions === b?.permissions)
  );
}
export function blocked(skips: Skip[], path: string) {
  return skips.some((s) => s.path === "." || s.path === path || path.startsWith(`${s.path}/`));
}
export function fingerprint(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode, s.nlink].join(":");
}
// A write in the same timestamp bucket as a prior read might leave identical
// metadata. Reject both recent files and readings made in that bucket.
// Node 24/libuv exposes Windows ChangeTime as ctime, distinct from birthtime.
// A missing FILETIME (0 ticks since 1601) may become negative Unix time.
export function reusable(
  s: BigIntStats,
  previous: Item | undefined,
  now: number,
  platform: NodeJS.Platform = process.platform,
  ntfsDevice?: bigint,
) {
  if (
    (platform === "win32" && (!ntfsDevice || ntfsDevice !== s.dev)) ||
    !previous?.sampled ||
    !s.ino ||
    s.ctimeNs <= 0n ||
    !s.mtimeNs ||
    !s.isFile() ||
    previous.stamp !== fingerprint(s)
  )
    return false;
  let latest = s.ctimeNs;
  if (s.mtimeNs > latest) latest = s.mtimeNs;
  const bucket =
    latest % 1000000000n === 0n
      ? 2000000000n
      : platform === "win32"
        ? 1000000000n
        : latest % 1000000n === 0n
          ? 1000000n
          : 1000n;
  return (
    latest + 1000000000n < BigInt(now) * 1000000n &&
    latest + bucket < BigInt(previous.sampled) * 1000000n
  );
}
async function metadata(path: string) {
  try {
    return await lstat(native(path), { bigint: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
    throw error;
  }
}
async function bytes(path: string, before: BigIntStats, max: number) {
  if (!before.isFile() || before.size > max || before.nlink > 1) throw new Error("not_regular");
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  if (before.size <= 65536) {
    const fd = openSync(native(path), flags);
    try {
      const stamp = fingerprint(before);
      if (fingerprint(fstatSync(fd, { bigint: true })) !== stamp) throw new Error("file_changed");
      const data = readFileSync(fd);
      if (
        BigInt(data.length) !== before.size ||
        fingerprint(fstatSync(fd, { bigint: true })) !== stamp
      )
        throw new Error("file_changed");
      return data;
    } finally {
      closeSync(fd);
    }
  }
  const file = await open(native(path), flags);
  try {
    const key = fingerprint(before);
    if (fingerprint(await file.stat({ bigint: true })) !== key) throw new Error("file_changed");
    const data = await file.readFile();
    if (
      BigInt(data.length) !== before.size ||
      fingerprint(await file.stat({ bigint: true })) !== key
    )
      throw new Error("file_changed");
    return data;
  } finally {
    await file.close();
  }
}
export async function inspect(path: string, name: string, max: number, info?: BigIntStats) {
  info ??= await retry(() => metadata(path));
  if (!info) return;
  if ((!info.isFile() && !info.isSymbolicLink()) || info.nlink > 1) throw new Error("unsupported");
  if (info.size > max) throw new Error("too_large");
  const sampled = Date.now();
  const data = info.isSymbolicLink()
    ? await readlink(native(path), { encoding: "buffer" })
    : await retry(() => bytes(path, info as BigIntStats, max));
  const item: Item = {
    path: name,
    mode: info.isSymbolicLink() ? "120000" : fileMode(Number(info.mode)),
    permissions: Number(info.mode & 0o777n),
    oid: blobId(data),
    binary: data.includes(0) || !isUtf8(data),
    stamp: fingerprint(info),
    sampled,
  };
  return { item, data };
}

export async function* scan(
  root: string,
  max: number,
  snapshot: Snapshot,
  links: boolean,
  options: CaptureOptions = {},
  base?: Snapshot,
  ntfsDevice?: bigint,
  inventory?: (path: string, info: BigIntStats) => void,
) {
  const forced = new Set(options.include);
  for (const path of options.include ?? []) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
      forced.add(path.slice(0, i));
  }
  const progress: SnapshotProgress = {
    phase: options.phase ?? "before",
    files: 0,
    bytes: 0,
    cached: 0,
    done: false,
  };
  const old = new Map(base?.files.map((f) => [f.path, f]));
  const known = new Set(base?.files.map((f) => f.oid));
  const skip = (path: string, reason: Skip["reason"]) => snapshot.skipped.push({ path, reason });
  const report = () => {
    options.onProgress?.({ ...progress });
    options.signal?.throwIfAborted();
  };
  let visited = 0,
    lastReport = 0;
  async function* visit(prefix: string, parents: Rule[]): AsyncGenerator<Payload> {
    const dir = join(root, prefix);
    let names: string[];
    try {
      if (keyForRoot(await canonical(dir)) !== keyForRoot(dir)) throw new Error("unsafe_path");
      names = await readdir(native(dir));
    } catch {
      skip(prefix.slice(0, -1) || ".", "unreadable");
      return;
    }
    let rules = parents;
    if (names.includes(".gitignore")) {
      const file = join(dir, ".gitignore");
      try {
        const meta = await metadata(file);
        if (meta?.isFile()) {
          // Rules are control data. Parse them afresh before considering any cached children.
          const patterns = await bytes(file, meta, Math.max(max, 1024 * 1024));
          rules = [
            ...parents,
            { prefix, matcher: ignore({ ignorecase: host.ignoreCase }).add(patterns.toString()) },
          ];
        }
      } catch {
        skip(prefix.slice(0, -1) || ".", "unreadable");
        return;
      }
    }
    for (const name of names.sort()) {
      if (++visited % 128 === 0) await yieldIO();
      options.signal?.throwIfAborted();
      const path = prefix + name;
      if (options.omit?.has(path)) continue;
      if (isGit(name) || (!forced.has(path) && defaults.has(name.toLowerCase()))) {
        skip(path, "ignored");
        continue;
      }
      if (!validPath(path)) {
        skip(path, "unsafe_path");
        continue;
      }
      const local = join(dir, name);
      let directory = false;
      let payload: Payload | undefined;
      try {
        // Bound synchronous work to small batches. Avoid a worker round trip per cache hit.
        let info: BigIntStats;
        try {
          info = lstatSync(native(local), { bigint: true });
        } catch {
          info = await retry(() => lstat(native(local), { bigint: true }));
        }
        if (info.isSymbolicLink() && !links) {
          skip(path, "unsupported");
          continue;
        }
        directory = info.isDirectory() && !info.isSymbolicLink();
        let ignored = false;
        for (const rule of rules) {
          const test = rule.matcher.test(path.slice(rule.prefix.length) + (directory ? "/" : ""));
          if (test.ignored || test.unignored) ignored = test.ignored;
        }
        if (ignored && !forced.has(path)) {
          skip(path, "ignored");
          continue;
        }
        if (!directory) {
          if (info.size > max) {
            skip(path, "too_large");
            continue;
          }
          if (inventory) {
            if ((!info.isFile() && !info.isSymbolicLink()) || info.nlink !== 1n) {
              skip(path, "unsupported");
              continue;
            }
            inventory(path, info);
          } else {
            const prior = old.get(path);
            if (prior && reusable(info, prior, Date.now(), process.platform, ntfsDevice)) {
              snapshot.files.push(prior);
              progress.cached++;
            } else {
              const file = await inspect(local, path, max, info);
              if (!file) {
                skip(path, "unreadable");
                continue;
              }
              if (
                options.localLinksOnly &&
                file.item.mode === "120000" &&
                !localLink(root, local, file.data)
              ) {
                skip(path, "unsafe_path");
                continue;
              }
              snapshot.files.push(file.item);
              if (!known.has(file.item.oid))
                payload = { oid: file.item.oid, path, mode: file.item.mode, data: file.data };
            }
          }
          progress.bytes += Number(info.size);
          progress.files++;
        }
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) throw error;
        const message = error instanceof Error ? error.message : "";
        skip(path, message === "too_large" || message === "unsupported" ? message : "unreadable");
        continue;
      }
      // Never translate cancellation, callback failures or Git errors into skipped files.
      if (directory) {
        snapshot.directories?.push(path);
        options.onDirectory?.(path);
        yield* visit(`${path}/`, rules);
      }
      if (payload) yield payload;
      const now = Date.now();
      if (now - lastReport >= 100) {
        report();
        lastReport = now;
      }
    }
  }
  report();
  const rules: Rule[] = options.exclude
    ? [{ prefix: "", matcher: ignore({ ignorecase: host.ignoreCase }).add(options.exclude) }]
    : [];
  yield* visit("", rules);
  options.signal?.throwIfAborted();
  return progress;
}
