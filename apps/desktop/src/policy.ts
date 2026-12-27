import { lstat, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, parse, relative, sep, win32 } from "node:path";
import { ServiceError } from "@olivercode/contracts";

function deny(): never {
  throw new ServiceError("access_denied");
}

export function webAddress(value: string) {
  if (value.length > 8192 || !/^https?:\/\//i.test(value) || /[\s\\]|\p{Cc}/u.test(value)) deny();
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname)
    deny();
  return url.href;
}
export function isWeb(value: string) {
  try {
    webAddress(value);
    return true;
  } catch {
    return false;
  }
}

export function previewRequest(url: string, resourceType: string) {
  const frame = resourceType === "mainFrame" || resourceType === "subFrame";
  return (!frame && /^(?:wss?|data|blob):/i.test(url)) || isWeb(url);
}

export function safePart(name: string) {
  return (
    name !== "" &&
    name !== "." &&
    name !== ".." &&
    !/[. ]$|[<>:"/\\|?*]|\p{Cc}|[\u202a-\u202e\u2066-\u2069]/u.test(name) &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)
  );
}
export function saveName(name: string, extension: string) {
  if (name.length > 180 || !safePart(name) || !/^[a-z0-9]{1,12}$/i.test(extension)) deny();
  return name.toLowerCase().endsWith(`.${extension.toLowerCase()}`) ? name : `${name}.${extension}`;
}

export function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

// Only a native selection or a previously verified grant can authorize a
// network path. Reject device namespaces, alternate streams and ambiguous forms.
export function localPath(path: string, allowUNC = false, platform = process.platform) {
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(path) || path.startsWith("//")) deny();
  if (platform === "win32") {
    const unc = allowUNC && /^\\\\[^\\]+\\[^\\]+(?:\\|$)/.test(path);
    if (!unc && !/^[a-z]:\\/i.test(path)) deny();
    const parts = path.slice(unc ? 2 : 3).split("\\");
    if (parts.at(-1) === "") parts.pop();
    if (!parts.every(safePart)) deny();
  } else if (!path.startsWith("/") || path.split("/").some((part) => part === "." || part === ".."))
    deny();
  return path;
}
export async function selectedFolder(path: string, dataDir: string, allowUNC = false) {
  const root = localPath(await realpath(localPath(path, allowUNC)), allowUNC);
  if (
    (root === parse(root).root && !root.startsWith("\\\\")) ||
    inside(root, dataDir) ||
    inside(dataDir, root) ||
    !(await lstat(root)).isDirectory()
  )
    deny();
  return root;
}

export function relativeFile(path: string) {
  if (win32.isAbsolute(path) || !path.split("/").every(safePart)) deny();
  return path;
}

const editable = new Set([
  ".txt",
  ".md",
  ".json",
  ".csv",
  ".log",
  ".css",
  ".xml",
  ".yaml",
  ".yml",
  ".toml",
]);
const document = new Set([
  ...editable,
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".docx",
  ".xlsx",
  ".pptx",
  ".rtf",
  ".html",
  ".htm",
  ".mp3",
  ".wav",
  ".mp4",
]);
export type FileTarget = { path: string; action: "default" | "folder" | "editor" };

// Do not dispatch unknown file associations, runnable bundles or aliases to the OS.
export async function fileTarget(
  root: string,
  input: string,
  mode: FileTarget["action"],
): Promise<FileTarget> {
  localPath(root, true);
  if ((await realpath(root)) !== root) deny();
  if (input === "") return { path: root, action: "folder" };
  let path = root;
  for (const part of relativeFile(input).split("/")) {
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink()) deny();
  }
  const canonical = localPath(await realpath(path), true);
  if (!inside(root, canonical) || relative(root, canonical) === "") deny();
  const stat = await lstat(canonical);
  if (stat.isDirectory()) return { path: canonical, action: "folder" };
  if (!stat.isFile() || stat.nlink !== 1 || !safePart(basename(canonical))) deny();
  const extension = extname(canonical).toLowerCase();
  const runnable = process.platform !== "win32" && !!(stat.mode & 0o111);
  const allowed = mode === "editor" ? editable : document;
  return { path: canonical, action: runnable || !allowed.has(extension) ? "folder" : mode };
}
