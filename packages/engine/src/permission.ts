import { lstat } from "node:fs/promises";
import { join, posix, sep, win32 } from "node:path";
import type { Approval } from "@olivercode/contracts";
import { physicalPath, validPath } from "@olivercode/snapshots";
import { pathKey } from "./paths.ts";
import { protectedPath } from "./protected-paths.ts";

export function editTarget(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
) {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  if (
    !target.trim() ||
    target.includes("\0") ||
    target.split(/[\\/]/).some((p) => p === ".." || /^\.git$/i.test(p))
  )
    return;
  if (windows) {
    if (/^(?:[a-z]:(?![\\/])|[\\/](?![\\/])|[\\/]{2}[?.])/i.test(target)) return;
    if (
      target
        .replace(/^[a-z]:/i, "")
        .split(/[\\/]/)
        .some(
          (p) => /[<>:"|?*]|[. ]$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p),
        )
    )
      return;
  } else if (target.includes("\\") || target.includes(":")) return;
  const resolved = path.resolve(root, target);
  const relative = path.relative(pathKey(root, platform), pathKey(resolved, platform));
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes("..")) return;
  const local = path.relative(root, resolved);
  if (!validPath(local.split(path.sep).join("/"), platform)) return;
  return local;
}

// A Windows absolute filename may use the short name of the workspace.
// Expand only the root portion. The untrusted suffix still goes through
// every component check, even for a new file that does not yet exist.
export async function editRelative(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
  lookup?: (path: string) => Promise<string>,
) {
  // A short workspace prefix may expand to the trusted root. Reject
  // protected components in its original spelling before that expansion.
  if (protectedPath(target, false)) return;
  const direct = editTarget(root, target, platform);
  if (direct || platform !== "win32" || !win32.isAbsolute(target)) return direct;
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^?.])/i.test(target) || target.split(/[\\/]/).includes(".."))
    return;
  const base = win32.normalize(root),
    path = win32.normalize(target);
  const depth = base.slice(win32.parse(base).root.length).split("\\").filter(Boolean).length;
  const drive = win32.parse(path).root;
  if (pathKey(win32.parse(base).root, platform) !== pathKey(drive, platform)) return;
  const parts = path.slice(drive.length).split("\\");
  if (parts.length <= depth) return;
  const prefix = win32.join(drive, ...parts.slice(0, depth));
  const actual = await physicalPath(prefix, platform, lookup);
  if (pathKey(actual, platform) !== pathKey(root, platform)) return;
  return editTarget(root, parts.slice(depth).join("\\"), platform);
}
export async function inside(root: string, path: string, requireExisting = false) {
  const rel = await editRelative(root, path);
  if (!rel || protectedPath(rel)) return false;
  let current = root;
  const parts = rel.split(sep);
  for (const [index, name] of parts.entries()) {
    current = join(current, name);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) return !requireExisting;
    if (info.isSymbolicLink()) return false;
    const actual = await physicalPath(current);
    if (protectedPath(actual) || !editTarget(root, actual)) return false;
    if (index === parts.length - 1) return info.isFile() && info.nlink === 1;
    if (!info.isDirectory()) return false;
  }
  return false;
}

// Unknown inputs may describe another command or additional paths. Only
// accept simple textual edits whose complete targets can be enumerated.
const newTextFields = new Set([
  "content",
  "file_text",
  "file_content",
  "text",
  "newText",
  "new_string",
  "newString",
]);

export async function safeEdit(root: string, approval: Approval) {
  if (
    approval.toolKind !== "edit" ||
    approval.command !== undefined ||
    approval.detailsMissing ||
    approval.rawInputTruncated
  )
    return false;
  const paths = new Set([...approval.paths, ...approval.diffs.map((d) => d.path)]);
  let edit = approval.diffs.length > 0;
  if (approval.rawInput !== undefined) {
    let input: unknown;
    try {
      input = JSON.parse(approval.rawInput);
    } catch {
      return false;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    for (const [key, value] of Object.entries(input)) {
      if (
        key === "replace_all" &&
        typeof value === "boolean" &&
        "file_path" in input &&
        "old_string" in input &&
        "new_string" in input
      )
        continue;
      if (typeof value !== "string") return false;
      if (["path", "file_path", "filePath"].includes(key)) paths.add(value);
      else if (newTextFields.has(key)) edit = true;
      else if (!["oldText", "old_string", "oldString"].includes(key)) return false;
    }
  }
  if (
    !edit ||
    !paths.size ||
    protectedPath(root) ||
    pathKey(await physicalPath(root)) !== pathKey(root)
  )
    return false;
  for (const path of paths) if (!(await inside(root, path))) return false;
  return true;
}
