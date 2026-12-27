import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { stat } from "./platform.ts";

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
    const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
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
      GIT_CONFIG_GLOBAL: nullFile,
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
  async save(id: string, files: AsyncIterable<{ path: string; mode: string; data: Buffer }>) {
    // Inline data never uses the index, checkout machinery or attribute filters.
    async function* commands() {
      yield `commit refs/heads/snapshot-${id}\ncommitter OliverCode <snapshot@olivercode.invalid> ${Math.floor(Date.now() / 1000)} +0000\ndata 0\n\n`;
      for await (const file of files) {
        const quoted = Buffer.from(file.path)
          .toString("latin1")
          .replace(/[^a-zA-Z0-9._/-]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`);
        yield `M ${file.mode} inline "${quoted}"\ndata ${file.data.length}\n`;
        yield file.data;
        yield "\n";
      }
      yield "done\n";
    }
    await this.run(["fast-import", "--quiet", "--done"], commands());
  }
  blob(oid: string) {
    if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error("invalid_blob");
    return this.run(["cat-file", "blob", oid]);
  }
}
