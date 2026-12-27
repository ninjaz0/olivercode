import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  blankNames,
  fillPrompts,
  ServiceError,
  type ToolFile,
  ToolManifest,
  toolFolderName,
} from "@olivercode/contracts";

const mib = 1024 * 1024;
export const maxArchive = 36 * mib;
export const maxManifest = mib;
export const manifestFile = "工具.json";
export const invalid = () => new ServiceError("invalid_tool");
export const tooLarge = () => new ServiceError("tool_too_large");
export const unsafe = () => new ServiceError("unsafe_tool_path");
export const collision = () => new ServiceError("duplicate_tool_file");
export const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

export function portable(path: string) {
  const parts = path.split("/");
  if (path.length > 200 || parts.length > 16) throw unsafe();
  for (const part of parts) {
    if (
      !part ||
      part === "__proto__" ||
      part !== toolFolderName(part) ||
      Buffer.byteLength(part) > 255 ||
      !part.isWellFormed() ||
      /~\d+(?:\.|$)/i.test(part)
    )
      throw unsafe();
  }
  return parts;
}

// Track intermediate components too. "A/x" and "a/y" must not silently merge on Windows.
export class Limits {
  private readonly names = new Map<string, { path: string; dir: boolean; explicit: boolean }>();
  private total = 0;

  add(path: string, size: number, dir = false) {
    const parts = portable(path);
    this.total += size;
    if (size > (path === manifestFile ? maxManifest : 16 * mib) || this.total > 32 * mib)
      throw tooLarge();
    for (const [i, part] of parts.entries()) {
      const name = parts.slice(0, i + 1).join("/");
      const key = name.toLowerCase().toUpperCase();
      const explicit = i === parts.length - 1;
      const folder = !explicit || dir;
      const old = this.names.get(key);
      if (old && (old.path !== name || old.dir !== folder || (old.explicit && explicit)))
        throw collision();
      if (!old || explicit) this.names.set(key, { path: name, dir: folder, explicit });
      if (this.names.size > 256) throw tooLarge();
      if (i === 0 && part.toLowerCase() === manifestFile && (part !== manifestFile || folder))
        throw unsafe();
    }
  }
}

export type Bundle = Map<string, Buffer>;
export function checkManifest(raw: unknown) {
  const parsed = ToolManifest.safeParse(raw);
  if (!parsed.success) throw invalid();
  const m = parsed.data;
  const names = blankNames(m.prompts);
  if (
    names.length > 40 ||
    !m.prompts.some((p) => p.trim()) ||
    new Set(m.blanks.map((b) => b.name)).size !== m.blanks.length ||
    m.blanks.some(
      (b) =>
        b.type === "pick" && (!b.options.length || new Set(b.options).size !== b.options.length),
    )
  )
    throw invalid();
  if (Buffer.byteLength(JSON.stringify(m)) > maxManifest) throw tooLarge();
  fillPrompts(m, {});
  return m;
}

export function manifestOf(files: Bundle) {
  const data = files.get(manifestFile);
  if (!data) throw invalid();
  try {
    return checkManifest(JSON.parse(utf8(data)));
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw invalid();
  }
}

export function setManifest(files: Bundle, manifest: ToolManifest) {
  const bytes = Buffer.from(`${JSON.stringify(checkManifest(manifest), null, 2)}\n`);
  files.set(manifestFile, bytes);
  const limits = new Limits();
  for (const [path, data] of files) limits.add(path, data.length);
}

const runnable =
  /\.(?:exe|com|bat|cmd|ps[12]?(?:xml|m1|d1)?|msi|msp|mst|scr|pif|cpl|dll|sys|reg|jar|hta|js|jse|mjs|cjs|ts|vbs?|vbe|ws[cfh]|sct|lnk|url|inf|ins|isp|msc|application|appref-ms|appx|msix|sh|bash|zsh|fish|command|run|app|desktop|bin|dylib|so|pyw?|pyz|rb|php|pl|lua|r|ahk|scpt|applescript|workflow|docm|xlsm|pptm|xlam|xll|xlsb|dotm|html?|svg)$/iu;
export function describe(files: Bundle, executable?: Set<string>): ToolFile[] {
  const result: ToolFile[] = [];
  for (const [path, data] of files) {
    if (path === manifestFile) continue;
    const magic = data.subarray(0, 4).toString("hex");
    result.push({
      path,
      size: data.byteLength,
      runnable:
        !!executable?.has(path) ||
        runnable.test(path) ||
        /^(2321|4d5a|7f454c46|feedface|feedfacf|cffaedfe|cafebabe)/.test(magic),
    });
  }
  return result;
}

export async function regularDir(dir: string) {
  if (!(await lstat(dir)).isDirectory()) throw unsafe();
}

// Check the opened object against lstat. Bound reads even if the file grows during the copy.
export async function readRegular(file: string, max: number) {
  const st = await lstat(file);
  if (!st.isFile() || st.nlink !== 1) throw unsafe();
  if (st.size > max) throw tooLarge();
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await fd.stat();
    if (
      !current.isFile() ||
      current.dev !== st.dev ||
      current.ino !== st.ino ||
      current.nlink !== 1 ||
      current.size !== st.size
    )
      throw unsafe();
    const data = Buffer.alloc(st.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await fd.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== st.size) throw invalid();
    return data.subarray(0, offset);
  } finally {
    await fd.close();
  }
}

export async function collect(
  files: Bundle,
  source: string,
  prefix = "",
  limits = new Limits(),
  executable?: Set<string>,
  signal?: AbortSignal,
) {
  const root = await realpath(source);
  const walk = async (file: string, path: string, expected: string) => {
    signal?.throwIfAborted();
    const st = await lstat(file);
    if (
      st.isSymbolicLink() ||
      (await realpath(file)).normalize("NFC") !== expected.normalize("NFC")
    )
      throw unsafe();
    if (path) limits.add(path, st.isDirectory() ? 0 : st.size, st.isDirectory());
    if (st.isDirectory()) {
      for await (const item of await opendir(file)) {
        const name = path ? `${path}/${item.name}` : item.name;
        await walk(join(file, item.name), name.normalize("NFC"), resolve(expected, item.name));
      }
    } else {
      if (!path || files.has(path)) throw collision();
      if (process.platform !== "win32" && st.mode & 0o111) executable?.add(path);
      files.set(path, await readRegular(file, st.size));
    }
  };
  await walk(source, prefix, root);
}

export async function fromFolder(source: string, executable?: Set<string>, signal?: AbortSignal) {
  await regularDir(source);
  const files: Bundle = new Map();
  await collect(files, source, "", new Limits(), executable, signal);
  return files;
}
