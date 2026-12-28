import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, open, rm, unlink } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { fileStat } from "./changes.ts";
import type { Machine } from "./machine.ts";
import { fail, fingerprint, identity, run, stat, windows } from "./process.ts";
import type { Repo } from "./repo.ts";

export async function attributeFilters(r: Repo, paths: string[]) {
  const result = new Map<string, string>();
  if (!paths.length) return result;
  const input = `${paths.join("\0")}\0`;
  for (const scope of [[], ["--cached"]]) {
    const rows = (
      await r.git.text(r.root, ["check-attr", ...scope, "--stdin", "-z", "filter"], { input })
    ).split("\0");
    if (rows.length !== paths.length * 3 + 1) fail("filter_required");
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i] ?? "",
        value = rows[i * 3 + 2];
      if (rows[i * 3] !== path || rows[i * 3 + 1] !== "filter" || !value) fail("filter_required");
      if (value === "unspecified" || value === "unset") continue;
      const previous = result.get(path);
      result.set(path, previous && previous !== value ? "multiple" : value);
    }
  }
  return result;
}

export function isPointer(data: Buffer) {
  return /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:[0-9a-f]{64}\nsize [0-9]+\n$/.test(
    data.toString("latin1"),
  );
}

async function hashFile(path: string, stamp: string, signal?: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const s = await file.stat({ bigint: true });
    if (!s.isFile() || s.nlink !== 1n || fingerprint(s) !== stamp) fail("stale_plan");
    const hash = createHash("sha256");
    for await (const bytes of file.createReadStream({ autoClose: false })) {
      if (signal?.aborted) fail("cancelled");
      hash.update(bytes);
    }
    if (fingerprint(await file.stat({ bigint: true })) !== stamp) fail("stale_plan");
    return { hash: hash.digest("hex"), size: s.size };
  } finally {
    await file.close();
  }
}
async function saveObject(r: Repo, src: string, hash: string, signal: AbortSignal) {
  let root = r.common;
  for (const part of ["lfs", "objects", hash.slice(0, 2), hash.slice(2, 4)]) {
    root = join(root, part);
    if (!(await stat(root))) await mkdir(root, { mode: 0o700 });
    await identity(root);
  }
  const dest = join(root, hash);
  const check = async (path: string) => {
    if ((await hashFile(path, fingerprint(await stat(path)), signal)).hash !== hash)
      fail("lfs_failed");
  };
  if (await stat(dest)) return check(dest);
  const temp = join(root, `.olivercode-${randomUUID()}`);
  await copyFile(src, temp, constants.COPYFILE_EXCL);
  try {
    await check(temp);
    if (signal.aborted) fail("cancelled");
    await link(temp, dest);
  } finally {
    await unlink(temp);
  }
}
// Preview only computes the public pointer. Run clean after consent in a
// disposable repository with no project config, then verify the pointer and
// bytes before adding an object to this checkout's LFS store.
export async function pointer(
  r: Repo,
  path: string,
  stamp: string,
  clean?: { tool: NonNullable<Machine["lfs"]>; signal: AbortSignal },
) {
  const source = join(r.root, path);
  const s = await fileStat(r.root, path);
  if (!s?.isFile() || fingerprint(s) !== stamp) fail("stale_plan");
  const { hash, size } = await hashFile(source, stamp, clean?.signal);
  const expected = Buffer.from(
    `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${size}\n`,
  );
  if (!clean) return expected;
  const { tool, signal } = clean;
  const temp = await mkdtemp(join(dirname(r.git.home), "lfs-"));
  try {
    await r.git.run(temp, ["init", "--quiet", `--template=${r.git.home}`], { signal });
    const file = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (fingerprint(await file.stat({ bigint: true })) !== stamp) fail("stale_plan");
      const result = await run(
        typeof tool === "string" ? tool : tool[0],
        [...(typeof tool === "string" ? [] : [tool[1]]), "clean", "--", path],
        {
          cwd: temp,
          stdinFile: file.fd,
          signal,
          timeout: 600000,
          limit: 2048,
          env: {
            HOME: r.git.home,
            USERPROFILE: r.git.home,
            XDG_CONFIG_HOME: r.git.home,
            SystemRoot: process.env.SystemRoot,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
            PATH: [
              dirname(r.git.exe),
              windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/usr/bin",
              "/bin",
            ].join(delimiter),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: windows ? "NUL" : "/dev/null",
            GIT_ALLOW_PROTOCOL: "",
            GIT_TERMINAL_PROMPT: "0",
          },
        },
      );
      if (
        !result.bytes.equals(expected) ||
        fingerprint(await file.stat({ bigint: true })) !== stamp
      )
        fail("lfs_failed");
    } finally {
      await file.close();
    }
    await saveObject(r, source, hash, signal);
    return expected;
  } catch (e) {
    if (e instanceof ServiceError && ["cancelled", "timeout", "stale_plan"].includes(e.code))
      throw e;
    fail("lfs_failed");
  } finally {
    await rm(temp, { force: true, recursive: true, maxRetries: 3 }).catch(() => {});
  }
}
