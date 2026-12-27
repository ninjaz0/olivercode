import { readdir } from "node:fs/promises";
import { posix } from "node:path";
import { setImmediate as yieldIO } from "node:timers/promises";
import { type FileItem, ServiceError } from "@olivercode/contracts";
import { code, locate, metadata, native, type Root, readBytes, same, validName } from "./paths.ts";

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
const fold = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);

interface Rule {
  prefix: string;
  pattern: string;
  dir: boolean;
  exclude: boolean;
}
async function rulesFor(root: Root, prefix: string) {
  try {
    const path = `${prefix}.gitignore`;
    const file = await readBytes(root, path, 1024 * 1024);
    if (file.bytes.length !== file.size) return [];
    const rules: Rule[] = [];
    for (const line of file.bytes.toString("utf8").split(/\r?\n/)) {
      const raw = line.trimEnd();
      if (!raw || raw.startsWith("#")) continue;
      const pattern = fold(
        raw
          .replace(/^!/, "")
          .replace(/\/$/, "")
          .replace(/^\\([#!])/, "$1"),
      );
      if (pattern)
        rules.push({ prefix, pattern, dir: raw.endsWith("/"), exclude: !raw.startsWith("!") });
    }
    return rules;
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "unsafe_path") return [];
    throw e;
  }
}
function ignored(rules: Rule[], path: string, name: string, dir: boolean) {
  if (defaults.has(name.toLowerCase())) return true;
  let result = false;
  for (const rule of rules) {
    if (rule.dir && !dir) continue;
    const local = rule.pattern.includes("/") ? path.slice(rule.prefix.length) : name;
    if (posix.matchesGlob(fold(local), rule.pattern.replace(/^\//, ""))) result = rule.exclude;
  }
  return result;
}
async function directory(root: Root, path: string, parent: Rule[], excluded: boolean, max: number) {
  const dir = locate(root, path);
  const id = metadata(dir);
  if (!id.isDirectory()) throw new ServiceError("not_directory");
  const prefix = path ? `${path}/` : "";
  const entries = await readdir(native(dir), { withFileTypes: true });
  const rules = entries.some((entry) => entry.name === ".gitignore")
    ? parent.concat(await rulesFor(root, prefix))
    : parent;
  if (locate(root, path) !== dir || !same(id, metadata(dir)))
    throw new ServiceError("file_changed");
  const items: FileItem[] = [];
  let truncated = false;
  for (const entry of entries) {
    const { name } = entry;
    if (!validName(name)) continue;
    if (items.length >= max) {
      truncated = true;
      break;
    }
    if (items.length % 512 === 511) await yieldIO();
    const kind = entry.isSymbolicLink()
      ? "link"
      : entry.isDirectory()
        ? "dir"
        : entry.isFile()
          ? "file"
          : "other";
    items.push({
      name,
      path: prefix + name,
      kind,
      ignored: excluded || kind === "other" || ignored(rules, prefix + name, name, kind === "dir"),
    });
  }
  return { items, truncated, rules };
}

export async function list(root: Root, path: string) {
  locate(root, path);
  const parents: Rule[] = [];
  let prefix = "",
    excluded = false;
  if (path)
    for (const name of path.split("/")) {
      parents.push(...(await rulesFor(root, prefix)));
      excluded ||= ignored(parents, prefix + name, name, true);
      prefix += `${name}/`;
    }
  const { items, truncated } = await directory(root, path, parents, excluded, 50000);
  items.sort(
    (a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || (a.name < b.name ? -1 : 1),
  );
  return { items, truncated };
}

export async function find(root: Root, query: string, limit = 50) {
  const needle = query.toLowerCase().replaceAll("\\", "/");
  const queue: { path: string; rules: Rule[] }[] = [{ path: "", rules: [] }];
  const paths: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const parent = queue[i];
    if (!parent) break;
    try {
      const { items, rules } = await directory(root, parent.path, parent.rules, false, Infinity);
      for (const item of items) {
        if (item.ignored) continue;
        if (item.kind === "dir") queue.push({ path: item.path, rules });
        if (item.kind === "file" && item.path.toLowerCase().includes(needle)) paths.push(item.path);
        if (paths.length >= limit) return { paths };
      }
    } catch (e) {
      if (!i || !["ENOENT", "EPERM", "EACCES", "ENOTDIR"].includes(code(e) ?? "")) throw e;
    }
  }
  return { paths };
}
