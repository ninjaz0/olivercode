import { fork } from "node:child_process";
import { basename, dirname, join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type FilesApi, type Handlers, ServiceError } from "@olivercode/contracts";
import { bom, content, digest, encode, maxEditable } from "./content.ts";
import {
  code,
  locate,
  metadata,
  type Root,
  readBytes,
  same,
  stamp,
  unsafe,
  validName,
} from "./paths.ts";

type Write = Handlers<typeof FilesApi>["write"];
type Target = Awaited<ReturnType<typeof readBytes>>;
type Base = Pick<Target, "parent"> & { bytes: Buffer };

async function replace(
  target: Pick<Target, "file" | "parent"> & Partial<Pick<Target, "before">>,
  hash: string | null,
  data: Buffer,
  verify: () => Promise<void>,
) {
  const cwd = dirname(target.file);
  const { parent } = target;
  if (!same(metadata(cwd), parent)) unsafe();
  const child = fork(
    new URL(import.meta.url.endsWith(".ts") ? "./replace.ts" : "./replace.mjs", import.meta.url),
    [
      basename(target.file),
      String(parent.dev),
      String(parent.ino),
      target.before ? stamp(target.before) : "-",
      hash ?? "-",
      target.before ? "replace" : hash === null ? "create" : "copy",
    ],
    {
      cwd,
      silent: true,
      execArgv: [],
      windowsHide: true,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
    },
  );
  return new Promise<string>((resolve, reject) => {
    let result: string | undefined;
    let error: unknown;
    child.once("error", reject);
    child.once("close", () => {
      if (error) reject(error);
      else if (result) resolve(result);
      else reject(new ServiceError("write_failed"));
    });
    child.on("message", async (message) => {
      if (message === "ready") {
        try {
          await verify();
        } catch (e) {
          error = e;
        }
        if (child.connected)
          child.send(error ? "cancel" : "commit", (e) => {
            if (e) error = e;
          });
      } else if (typeof message === "string") result = message;
    });
    // The child can reject a stale target before reading its stdin.
    child.stdin?.on("error", () => {}).end(data);
    child.stdout?.resume();
    child.stderr?.resume();
  });
}

export async function read(root: Root, path: string) {
  for (let n = 0; ; n++) {
    try {
      const target = await readBytes(root, path);
      return { current: content(target.bytes, target.size), target };
    } catch (e) {
      if (code(e) === "ENOENT" || code(e) === "ENOTDIR")
        return { current: { kind: "missing" as const } };
      if (n >= 2 || code(e) !== "file_changed") throw e;
    }
  }
}

export async function save(
  root: Root,
  input: Parameters<Write>[0],
  verify: () => Promise<void>,
  remember: (target: Base, hash: string) => void,
): ReturnType<Write> {
  const { path, baseHash, text, encoding, eol } = input;
  const { current, target } = await read(root, path);
  if (baseHash === null) {
    if (!validName(path) || !path.toLowerCase().endsWith(".md") || encoding !== "utf8") unsafe();
    if (current.kind !== "missing") return { status: "conflict", current };
    const data = Buffer.from(text, "utf8");
    if (data.length > maxEditable || text.includes("\0") || !text.isWellFormed())
      throw new ServiceError("not_editable");
    const result = await replace(
      { file: join(root.dir, path), parent: root.id },
      null,
      data,
      verify,
    );
    if (result === "saved") return { status: "saved", hash: digest(data) };
    if (result === "conflict")
      return { status: "conflict", current: (await read(root, path)).current };
    throw new ServiceError(result);
  }
  if (!target || current.hash !== baseHash) return { status: "conflict", current };
  if (current.kind !== "text" || current.truncated) throw new ServiceError("not_editable");
  // Autosave can temporarily leave a GB18030 document entirely ASCII, or remove
  // its last newline. The original format is then ambiguous until the next edit.
  const ascii = current.encoding === "utf8" && current.text.length === target.size;
  if (
    (encoding !== current.encoding && !(ascii && encoding === "gb18030")) ||
    (eol !== current.eol && current.text.includes("\n"))
  )
    throw new ServiceError("encoding_changed");
  const data = encode(text, { ...current, encoding, eol }, target.bytes);
  if (data === target.bytes) return { status: "saved", hash: baseHash };
  for (let n = 0; ; n++) {
    const result = await replace(target, baseHash, data, async () => {
      await verify();
      try {
        if (locate(root, path) !== target.file) unsafe();
      } catch (e) {
        if (code(e) === "ENOENT") throw new ServiceError("file_changed");
        throw e;
      }
    }).catch((e: unknown) => {
      if (code(e) === "file_changed" || code(e) === "ENOENT") return "conflict";
      throw e;
    });
    if (result === "saved") {
      const hash = digest(data);
      remember({ ...target, bytes: data }, hash);
      return { status: "saved", hash };
    }
    if (result === "conflict")
      return { status: "conflict", current: (await read(root, path)).current };
    if (result !== "file_busy" || n >= 3) throw new ServiceError(result);
    await delay(40 * (n + 1));
  }
}

// A partial read, preview handle or guessed file name cannot authorize a sibling write.
// Keep only metadata and the possible BOM, never another copy of the document.
export function copyBases() {
  const issued = new Map<string, { parent: Target["parent"]; prefix: Buffer }>();
  const key = (root: Root, path: string, hash: string) =>
    JSON.stringify([root.dir, String(root.id.dev), String(root.id.ino), path, hash]);
  function remember(root: Root, path: string, target: Base, hash: string) {
    const id = key(root, path, hash);
    issued.delete(id);
    issued.set(id, { parent: target.parent, prefix: Buffer.from(target.bytes.subarray(0, 3)) });
    if (issued.size > 1024) issued.delete(issued.keys().next().value ?? "");
  }
  async function copy(
    root: Root,
    input: Parameters<Handlers<typeof FilesApi>["saveCopy"]>[0],
    verify: () => Promise<Root>,
  ) {
    const { path, baseHash, encoding, eol, text } = input;
    const grant = issued.get(key(root, path, baseHash));
    if (!grant) throw new ServiceError("not_editable");
    const { parent } = grant;
    const { dir, base } = posix.parse(path);
    function directory(current: Root) {
      const cwd = locate(current, dir);
      if (!same(parent, metadata(cwd))) unsafe();
      return cwd;
    }
    const file = join(directory(root), base);
    const data = encode(
      text,
      { kind: "text", text: "", size: 0, hash: baseHash, encoding, eol, truncated: false },
      bom(grant.prefix, encoding),
    );
    const result = await replace({ file, parent: grant.parent }, baseHash, data, async () => {
      const current = await verify();
      if (
        key(current, path, baseHash) !== key(root, path, baseHash) ||
        join(directory(current), base) !== file
      )
        unsafe();
    });
    if (!result.startsWith("copy:")) throw new ServiceError(result);
    return { path: posix.join(dir, result.slice(5)) };
  }
  return { remember, copy, clear: () => issued.clear() };
}
