import { type BigIntStats, constants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { maxEditable } from "./content.ts";

export type Trust = (realProjectDir: string) => boolean | Promise<boolean>;
export const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
export const native = (path: string) =>
  process.platform === "win32" ? win32.toNamespacedPath(path) : path;
export function windowsRoot(input: string) {
  const path = input
    .replaceAll("/", "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
  if (!/^(?:[a-z]:\\|\\\\[^.?#\\][^\\]*\\[^\\]+)/i.test(path)) unsafe();
  const names = path
    .slice(path.startsWith("\\\\") ? 2 : 3)
    .split("\\")
    .filter(Boolean);
  if (!names.every(validName)) unsafe();
  return path;
}
const real = (path: string) => {
  const result = realpathSync.native(native(path));
  return process.platform === "win32" ? windowsRoot(result) : result;
};
export const metadata = (path: string) => lstatSync(native(path), { bigint: true });
export const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
export const stamp = (s: BigIntStats) =>
  [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode, s.nlink].join(":");

export function unsafe(): never {
  throw new ServiceError("unsafe_path");
}
export function validName(name: string) {
  return (
    !!name &&
    name.isWellFormed() &&
    !/[\\/<>:"|?*]/.test(name) &&
    !/[. ]$/.test(name) &&
    !Array.from(name).some((c) => c.charCodeAt(0) < 32) &&
    !/^(?:con(?:in\$|out\$)?|prn|aux|nul|clock\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) &&
    !/^(?:\.git|git~1)$/i.test(name.normalize("NFC").replace(/[\u200c-\u200f\ufeff]/g, ""))
  );
}
export function validate(path: string) {
  if (!path.split("/").every(validName)) unsafe();
}
export function rootPath(path: string) {
  if (!isAbsolute(path) || path.includes("\0") || path.split(/[\\/]/).includes("..")) unsafe();
  if (process.platform === "win32") path = windowsRoot(path);
  const root = real(path);
  if (!metadata(root).isDirectory() || root.split(sep).some((s) => /^\.git$/i.test(s))) unsafe();
  return root;
}

export interface Root {
  dir: string;
  id: BigIntStats;
}
export function check(root: Root) {
  if (real(root.dir) !== root.dir || !same(metadata(root.dir), root.id)) unsafe();
}
export async function trusted(projectDir: string, isTrusted: Trust) {
  const dir = rootPath(projectDir);
  const root = { dir, id: metadata(dir) };
  if (!(await isTrusted(dir))) throw new ServiceError("not_trusted");
  check(root);
  return root;
}

// Resolve each component separately so an intermediate link cannot leave and re-enter the tree.
// Also compare the actual ancestor identity on case-sensitive Windows volumes.
export function locate(root: Root, path: string) {
  check(root);
  if (path === "") return root.dir;
  validate(path);
  let dir = root.dir;
  for (const name of path.split("/")) {
    const next = join(dir, name);
    const stat = metadata(next);
    dir = real(next);
    const rel = relative(root.dir, dir);
    if (isAbsolute(rel) || rel === "" || !rel.split(sep).every(validName)) unsafe();
    const ancestor = dir.slice(0, -rel.length);
    if (!same(root.id, metadata(ancestor))) unsafe();
    if (!stat.isSymbolicLink() && !same(stat, metadata(dir))) unsafe();
  }
  return dir;
}

export async function readBytes(root: Root, path: string, limit = maxEditable, start?: number) {
  validate(path);
  const file = locate(root, path);
  const parent = metadata(dirname(file));
  if (!parent.isDirectory()) unsafe();
  const before = metadata(file);
  if (!before.isFile() || before.nlink !== 1n) unsafe();
  const handle = await open(
    native(file),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const verify = async () => {
      const opened = await handle.stat({ bigint: true });
      if (
        locate(root, path) !== file ||
        !same(parent, metadata(dirname(file))) ||
        stamp(opened) !== stamp(before) ||
        stamp(metadata(file)) !== stamp(before)
      )
        throw new ServiceError("file_changed");
    };
    await verify();
    const size = Number(before.size);
    const length =
      start === undefined
        ? size > limit
          ? Math.min(limit, 256 * 1024)
          : size
        : Math.min(limit, Math.max(0, size - start));
    const bytes = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < bytes.length; ) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        (start ?? 0) + offset,
      );
      if (!bytesRead) throw new ServiceError("file_changed");
      offset += bytesRead;
    }
    await verify();
    return { file, parent, before, bytes, size };
  } finally {
    await handle.close();
  }
}
