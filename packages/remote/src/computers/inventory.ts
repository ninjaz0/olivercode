import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type RemoteReply, remoteChunk, ServiceError } from "@olivercode/contracts";
import { locate, metadata, native, rootPath, stamp, validate } from "../../../files/src/paths.ts";
import { type Snapshot, scan } from "../../../snapshots/src/scan.ts";
import { clean, protectedFile } from "../project.ts";

export function allowedPath(path: string) {
  try {
    validate(path);
  } catch {
    return false;
  }
  return (
    !protectedFile(path) &&
    clean(path) === path &&
    !/(?:^|\/)(?:\.gitmodules|\.gitconfig|\.git-credentials|\.yarnrc(?:\.yml)?|\.yarn|\.cursor|\.vscode|\.idea|\.venv|vendor|node_modules|\.pnpm-store|\.cache|\.next|dist|coverage|__pycache__|\.olivercode|\.env[^/]*|\.DS_Store)(?:\/|$)/i.test(
      path.normalize("NFKC"),
    )
  );
}
export function source(dir: string, path: string) {
  if (!allowedPath(path) || rootPath(dir) !== dir) throw new ServiceError("unsafe_path");
  const root = { dir, id: metadata(dir) };
  const file = locate(root, path);
  let parent = dir;
  for (const name of path.split("/")) {
    parent = join(parent, name);
    if (metadata(parent).isSymbolicLink()) throw new ServiceError("unsafe_path");
  }
  const info = metadata(file);
  if (!info.isFile() || info.nlink !== 1n || file !== parent) throw new ServiceError("unsafe_path");
  return info;
}
// Read only from the descriptor whose identity and change times we checked,
// and scan across boundaries so a credential cannot straddle two blocks.
export async function inspectFile(
  dir: string,
  path: string,
  signal: AbortSignal,
  consume?: (part: Buffer) => Promise<void>,
) {
  const before = source(dir, path);
  const file = await open(
    native(join(dir, path)),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const check = async () => {
      signal.throwIfAborted();
      if (
        stamp(before) !== stamp(await file.stat({ bigint: true })) ||
        stamp(before) !== stamp(source(dir, path))
      )
        throw new ServiceError("source_changed");
    };
    await check();
    const hash = createHash("sha256");
    let tail = "",
      size = 0;
    for (;;) {
      signal.throwIfAborted();
      const data = Buffer.allocUnsafe(remoteChunk);
      const { bytesRead } = await file.read(data);
      if (!bytesRead) break;
      const part = data.subarray(0, bytesRead);
      const text = tail + part.toString("utf8");
      if (
        clean(text) !== text ||
        (size === 0 &&
          /^version https:..git-lfs\.github\.com\/spec\/v1\r?\noid sha256:/i.test(text))
      )
        throw new ServiceError("private_file");
      tail = text.slice(-512);
      size += bytesRead;
      hash.update(part);
      if (consume) await consume(part);
    }
    await check();
    if (BigInt(size) !== before.size) throw new ServiceError("source_changed");
    return { path, size, hash: hash.digest("hex"), executable: !!(Number(before.mode) & 0o111) };
  } finally {
    await file.close();
  }
}
export type Item = Awaited<ReturnType<typeof inspectFile>>;
export async function inventory(dir: string, signal: AbortSignal) {
  if (rootPath(dir) !== dir) throw new ServiceError("unsafe_path");
  const paths: string[] = [];
  const snapshot: Snapshot = { id: randomUUID(), files: [], skipped: [] };
  const list = scan(
    dir,
    Number.MAX_SAFE_INTEGER,
    snapshot,
    false,
    { signal, exclude: ".ssh/\n.aws/\n.gnupg/\n.codex/\n.claude/\n.vendor/\n.venv/\nvendor/\n" },
    undefined,
    undefined,
    (path) => paths.push(path),
  );
  await list.next();
  const skipped = snapshot.skipped.map((s) => clean(s.path));
  const files: Item[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (!allowedPath(path)) {
      skipped.push(clean(path));
      continue;
    }
    const key = path.normalize("NFC").toLowerCase();
    if (seen.has(key)) throw new ServiceError("name_conflict");
    seen.add(key);
    try {
      files.push(await inspectFile(dir, path, signal));
    } catch (error) {
      if (error instanceof ServiceError && error.code === "private_file") skipped.push(path);
      else throw error;
    }
  }
  return { files, skipped, git: snapshot.skipped.some((s) => s.path === ".git") };
}
export function version(files: Item[]) {
  return createHash("sha256")
    .update(JSON.stringify(files.map((f) => [f.path.normalize("NFC"), f.hash])))
    .digest("hex");
}
export type Capacity = Extract<RemoteReply, { type: "capacity" }>;
