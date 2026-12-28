import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { readlink } from "node:fs/promises";
import { join } from "node:path";
import type { Change, FileDiff, GitSource } from "@olivercode/contracts";
import { checkedOid, checkPath, fail, fingerprint, identity, regular, stat } from "./process.ts";
import { basePoint, current, type Repo } from "./repo.ts";

export type Blob = { mode: string; oid: string };
export type Entry = { before?: Blob; after?: Blob; disk?: string; change: Change };
export const maxFile = 16 * 1024 * 1024;
export function blob(mode?: string, oid?: string) {
  if (!mode || mode === "000000") return;
  return { mode, oid: checkedOid(oid) };
}
export async function fileStat(root: string, path: string) {
  let dir = root;
  for (const part of checkPath(path).split("/").slice(0, -1)) {
    dir = join(dir, part);
    const info = await stat(dir);
    if (!info || info.isFile()) return;
    if (!info.isDirectory() || info.isSymbolicLink()) fail("unsafe_path");
    await identity(dir);
  }
  return stat(join(root, path));
}
export async function disk(root: string, path: string, stamp?: string) {
  const info = await fileStat(root, path);
  if (stamp && fingerprint(info) !== stamp) fail("stale_plan");
  if (!info) return;
  const target = join(root, path);
  const data = info.isSymbolicLink()
    ? await readlink(target, { encoding: "buffer" })
    : await regular(target, maxFile);
  if (!data || fingerprint(await fileStat(root, path)) !== fingerprint(info)) fail("stale_plan");
  return data;
}
export async function content(r: Repo, file?: Blob, env?: NodeJS.ProcessEnv) {
  if (!file) return;
  if (file.mode === "160000") return Buffer.from(`Subproject commit ${checkedOid(file.oid)}\n`);
  if (!["100644", "100755", "120000"].includes(file.mode)) fail("unsupported_checkout");
  return (
    await r.git.run(r.root, ["cat-file", "blob", checkedOid(file.oid)], { limit: maxFile, env })
  ).bytes;
}
export function diff(change: Change, before?: Buffer, after?: Buffer): FileDiff {
  const binary = [before, after].some((b) => b && (b.includes(0) || !isUtf8(b)));
  const encoding = binary ? "base64" : "utf8";
  return {
    change: { ...change, binary },
    before: before?.toString(encoding),
    after: after?.toString(encoding),
  };
}
export async function file(r: Repo, entry: Entry) {
  const [before, after] = await Promise.all([
    content(r, entry.before),
    entry.disk ? disk(r.root, entry.change.path, entry.disk) : content(r, entry.after),
  ]);
  return diff(entry.change, before, after);
}
async function comparison(r: Repo, source: GitSource) {
  if (source.kind === "commit") {
    const right = checkedOid(source.oid);
    const raw = (await r.git.run(r.root, ["cat-file", "commit", right], { limit: 4 * 1024 * 1024 }))
      .bytes;
    const parent = raw.toString("utf8", 0, 200).split("\n")[1];
    const left = parent?.startsWith("parent ") ? checkedOid(parent.slice(7)) : undefined;
    if (
      left &&
      (await r.git.run(r.root, ["cat-file", "-e", `${left}^{commit}`], { accept: [1, 128] }))
        .code !== 0
    )
      fail("missing_history");
    return { left, right, includeWorking: false, base: undefined };
  }
  const { head } = await current(r);
  if (source.kind === "working")
    return { left: head, right: head, includeWorking: true, base: undefined };
  if (!head) fail("no_commits");
  return {
    ...(await basePoint(r, head, source.base)),
    right: head,
    includeWorking: source.includeWorking,
  };
}
const maxChanges = 10000;
export async function changes(r: Repo, source: GitSource) {
  const scope = await comparison(r, source);
  const { left, right, includeWorking } = scope;
  const entries = new Map<string, Entry>();
  const flags = [
    "--raw",
    "--no-abbrev",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    includeWorking ? "--ignore-submodules=all" : "--ignore-submodules=none",
  ];
  const rows = includeWorking
    ? left
      ? await r.git.text(r.root, ["diff", ...flags, left, "--"])
      : ""
    : await r.git.text(r.root, [
        "diff-tree",
        "--no-commit-id",
        "--root",
        "-r",
        ...flags,
        ...(left ? [left] : []),
        checkedOid(right),
        "--",
      ]);
  const parts = rows.split("\0");
  for (let i = 0; i + 1 < parts.length && entries.size <= maxChanges; i += 2) {
    const [mode, to, oid, next, status] = parts[i]?.slice(1).split(" ") ?? [];
    const path = checkPath(parts[i + 1] ?? "");
    if (!status || !"ADMT".includes(status)) fail("git_busy");
    const before = blob(mode, oid);
    const after = includeWorking ? undefined : blob(to, next);
    entries.set(path, {
      before,
      after,
      change: {
        path,
        binary: false,
        kind: status === "A" ? "added" : status === "D" ? "deleted" : "modified",
        beforeMode: before?.mode,
        afterMode: to === "000000" ? undefined : to,
      },
    });
  }
  if (includeWorking) {
    const extra = await r.git.text(r.root, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      ...(left ? [] : ["--cached"]),
    ]);
    for (const path of extra.split("\0")) {
      if (!path || entries.size > maxChanges) break;
      const previous = entries.get(path)?.before;
      entries.set(checkPath(path), {
        before: previous,
        change: { path, kind: previous ? "modified" : "added", binary: false },
      });
    }
    const files = [...entries.values()];
    for (let i = 0; i < files.length; i += 32)
      await Promise.all(
        files.slice(i, i + 32).map(async (e) => {
          const s = await fileStat(r.root, e.change.path);
          if (s?.isDirectory() && e.change.kind === "deleted") return;
          e.disk = fingerprint(s);
          if (!s && !e.before) entries.delete(e.change.path);
        }),
      );
  }
  return {
    entries,
    info: {
      ...scope,
      viewId: randomUUID(),
      truncated: entries.size > maxChanges,
      changes: [...entries.values()].slice(0, maxChanges).map((e) => e.change),
    },
  };
}
