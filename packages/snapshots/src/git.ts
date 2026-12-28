import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { deflate, deflateRawSync } from "node:zlib";
import { host, stat, syncDir } from "./platform.ts";
import type { Payload, Snapshot } from "./scan.ts";

const compress = promisify(deflate);
export class ObjectStore {
  private readonly git: string;
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly empty: string;
  constructor(git: string, data: string, root: string) {
    if (!isAbsolute(git)) throw new Error("git_path_must_be_absolute");
    this.git = git;
    this.cwd = data;
    this.empty = join(data, "empty");
    this.env = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: this.empty,
      USERPROFILE: this.empty,
      XDG_CONFIG_HOME: this.empty,
      LC_ALL: "C",
      GIT_DIR: join(data, "objects.git"),
      GIT_WORK_TREE: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: host.nullFile,
      GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_LFS_SKIP_SMUDGE: "1",
    };
  }
  async init() {
    await mkdir(this.empty, { recursive: true });
    if (!(await stat(join(this.cwd, "objects.git", "HEAD"))))
      await this.run([
        "init",
        "--quiet",
        "--initial-branch=unused",
        "--object-format=sha1",
        `--template=${this.empty}`,
      ]);
  }
  private async run(args: string[], input?: AsyncIterable<Buffer | string>) {
    const child = spawn(
      this.git,
      [
        "-c",
        `core.hooksPath=${this.empty}`,
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.longpaths=true",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "gc.auto=0",
        "-c",
        "core.logAllRefUpdates=false",
        "-c",
        "core.fsync=all",
        ...args,
      ],
      { cwd: this.cwd, env: this.env, windowsHide: true, stdio: "pipe" },
    );
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.resume();
    const done = new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (exit) =>
        exit === 0 ? resolve() : reject(new Error("snapshot_git_failed")),
      );
    });
    const write = input ? pipeline(input, child.stdin) : Promise.resolve(child.stdin.end());
    try {
      await Promise.all([done, write]);
    } catch (error) {
      if (child.exitCode === null) child.kill();
      await Promise.allSettled([done, write]);
      throw error;
    }
    return Buffer.concat(output);
  }
  // fast-import uses its own compressor for inline blobs. Large inputs can
  // instead be stored as ordinary Git loose objects, under their content id.
  private async largeBlob(file: Payload) {
    const dir = join(this.cwd, "objects.git", "objects", file.oid.slice(0, 2));
    const path = join(dir, file.oid.slice(2));
    if (await stat(path)) return;
    const sample = file.data.subarray(0, 32768);
    const level = deflateRawSync(sample, { level: 1 }).length > sample.length * 0.99 ? 0 : 1;
    const packed = await compress(
      Buffer.concat([Buffer.from(`blob ${file.data.length}\0`), file.data]),
      { level },
    );
    await mkdir(dir, { recursive: true });
    const temp = join(dir, `tmp-${randomUUID()}`);
    const f = await open(temp, "wx", 0o600);
    try {
      try {
        await f.writeFile(packed);
        await f.sync();
      } finally {
        await f.close();
      }
      await rename(temp, path);
      await syncDir(dir);
    } finally {
      await rm(temp, { force: true });
    }
  }
  async save(snapshot: Snapshot, files: AsyncIterable<Payload>, signal?: AbortSignal) {
    const store = this;
    function quote(path: string) {
      return Buffer.from(path)
        .toString("latin1")
        .replace(/[^a-zA-Z0-9._/-]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`);
    }
    async function* commands() {
      yield `commit refs/heads/snapshot-${snapshot.id}\ncommitter OliverCode <snapshot@olivercode.invalid> ${Math.floor(Date.now() / 1000)} +0000\ndata 0\n\n`;
      const written = new Set<string>();
      for await (const file of files) {
        signal?.throwIfAborted();
        if (file.data.length >= 1024 * 1024) {
          await store.largeBlob(file);
          continue;
        }
        written.add(file.path);
        yield `M ${file.mode} inline "${quote(file.path)}"\ndata ${file.data.length}\n`;
        yield file.data;
        yield "\n";
      }
      let batch = "";
      for (const file of snapshot.files) {
        if (written.has(file.path)) continue;
        batch += `M ${file.mode} ${file.oid} "${quote(file.path)}"\n`;
        if (batch.length >= 65536) {
          yield batch;
          batch = "";
          signal?.throwIfAborted();
        }
      }
      if (batch) yield batch;
      signal?.throwIfAborted();
      yield "done\n";
    }
    try {
      await this.run(
        ["-c", "core.compression=1", "fast-import", "--big-file-threshold=1m", "--quiet", "--done"],
        commands(),
      );
    } catch (error) {
      // An aborted import may have already persisted loose blobs. This private
      // store serializes writers. Prune only unreachable objects after exit.
      if (signal?.aborted) await this.run(["prune", "--expire=now"]);
      throw error;
    }
  }
  async lineCounts(before: string, after: string) {
    const output = await this.run([
      "diff-tree",
      "--no-commit-id",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--text",
      "-r",
      "--numstat",
      "-z",
      `refs/heads/snapshot-${before}`,
      `refs/heads/snapshot-${after}`,
      "--",
    ]);
    const counts = new Map<string, { additions: number; deletions: number }>();
    for (const row of output.toString().split("\0")) {
      if (!row) continue;
      const [a, d, ...path] = row.split("\t");
      if (!/^\d+$/.test(a ?? "") || !/^\d+$/.test(d ?? "")) continue;
      counts.set(path.join("\t"), { additions: Number(a), deletions: Number(d) });
    }
    return counts;
  }
  async blobCounts(before: string, after: string) {
    if (![before, after].every((id) => /^[a-f0-9]{40}$/.test(id))) throw new Error("invalid_blob");
    const output = await this.run([
      "diff",
      "--numstat",
      "--text",
      "--no-ext-diff",
      "--no-textconv",
      before,
      after,
      "--",
    ]);
    const [additions, deletions] = output.toString().split("\t");
    return { additions: Number(additions ?? 0), deletions: Number(deletions ?? 0) };
  }
  async drop(ids: string[]) {
    if (!ids.length) return;
    if (ids.some((id) => !/^[0-9a-f-]{36}$/.test(id))) throw new Error("invalid_ref");
    await this.run(
      ["update-ref", "--stdin"],
      (async function* () {
        for (const id of ids) yield `delete refs/heads/snapshot-${id}\n`;
      })(),
    );
    // Only this private object database is maintained. Do not start Git's
    // repository-wide housekeeping or its background processes.
    await this.run(["repack", "-Adq"]);
    await this.run(["prune", "--expire=now"]);
  }
  blob(oid: string) {
    if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error("invalid_blob");
    return this.run(["cat-file", "blob", oid]);
  }
}
