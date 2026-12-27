import { fork } from "node:child_process";
import { basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type FilesApi, type Handlers, ServiceError } from "@olivercode/contracts";
import { content, digest, encode } from "./content.ts";
import { code, locate, metadata, type Root, readBytes, same, stamp, unsafe } from "./paths.ts";

type Write = Handlers<typeof FilesApi>["write"];
type Target = Awaited<ReturnType<typeof readBytes>>;

async function replace(target: Target, hash: string, data: Buffer, verify: () => Promise<void>) {
  const cwd = dirname(target.file);
  const { parent } = target;
  if (!same(metadata(cwd), parent)) unsafe();
  const child = fork(
    new URL(import.meta.url.endsWith(".ts") ? "./replace.ts" : "./replace.mjs", import.meta.url),
    [basename(target.file), String(parent.dev), String(parent.ino), stamp(target.before), hash],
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
): ReturnType<Write> {
  const { path, baseHash, text, encoding, eol } = input;
  const { current, target } = await read(root, path);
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
    if (result === "saved") return { status: "saved", hash: digest(data) };
    if (result === "conflict")
      return { status: "conflict", current: (await read(root, path)).current };
    if (result !== "file_busy" || n >= 3) throw new ServiceError(result);
    await delay(40 * (n + 1));
  }
}
