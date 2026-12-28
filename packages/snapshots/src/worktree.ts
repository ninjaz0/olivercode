import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { host, keyForRoot, native, stat, syncDir, validPath } from "./platform.ts";
import { fingerprint } from "./scan.ts";

const execute = promisify(execFile);
async function paused(dir: string) {
  for (const name of [
    "MERGE_HEAD",
    "MERGE_AUTOSTASH",
    "REBASE_HEAD",
    "rebase-apply",
    "rebase-merge",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
    "index.lock",
    "BISECT_START",
    "BISECT_LOG",
    "AUTO_MERGE",
    "SQUASH_MSG",
    "refs/autostash",
    "autostash",
    "refs/bisect",
  ])
    if (await stat(join(dir, name))) return true;
  return false;
}
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export interface Worktree {
  branch: string;
  commit: string;
  admin?: string;
  identity?: string;
  repository?: string;
  refStamp?: string;
  index?: string;
}
export interface GitFile {
  path: string;
  size: number;
  mode: string;
  oid: string;
}
export async function identity(path: string) {
  const info = await lstat(native(path), { bigint: true });
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    !info.ino ||
    keyForRoot(await realpath(native(path))) !== keyForRoot(path)
  )
    throw new Error("unsafe_directory");
  return `${info.dev}:${info.ino}`;
}

async function control(path: string) {
  const info = await stat(path);
  if (!info?.isFile() || info.nlink !== 1 || info.size > 65536) throw new Error("invalid_worktree");
  return (await readFile(native(path), "utf8")).replace(/\r?\n$/, "");
}

// Read-only plumbing against the source. In particular, never check out
// paths: checkout can invoke filters and re-encode the user's file bytes.
export class Repository {
  private readonly git: string;
  private readonly root: string;
  constructor(git: string, root: string) {
    if (!isAbsolute(git)) throw new Error("git_path_must_be_absolute");
    this.git = git;
    this.root = root;
  }
  private async run(args: string[], cwd = this.root, limit = 64 * 1024 * 1024) {
    // Other Git clients may be registering a linked tree at the same time.
    // Only retry reads, never repeat a ref or worktree mutation blindly.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.invoke(args, cwd, limit);
      } catch (error) {
        if (
          attempt >= 3 ||
          !["rev-parse", "for-each-ref", "ls-files", "ls-tree", "worktree"].includes(
            args[0] ?? "",
          ) ||
          (args[0] === "worktree" && args[1] !== "list") ||
          !/commondir/i.test(String((error as { stderr?: Buffer }).stderr))
        )
          throw error;
        await delay(25 * (attempt + 1));
      }
    }
  }
  private async invoke(args: string[], cwd: string, limit: number) {
    const { stdout } = await execute(
      this.git,
      [
        "-c",
        `core.hooksPath=${host.nullFile}`,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.longpaths=true",
        "-c",
        "core.splitIndex=false",
        "-c",
        "core.sparseCheckout=false",
        "-c",
        "branch.autoSetupMerge=false",
        "-c",
        "branch.autoSetupRebase=never",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "-c",
        "worktree.useRelativePaths=false",
        "-c",
        "submodule.recurse=false",
        ...args,
      ],
      {
        cwd,
        windowsHide: true,
        maxBuffer: limit,
        encoding: "buffer",
        timeout: 120000,
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_CEILING_DIRECTORIES: dirname(cwd),
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: host.nullFile,
          GIT_ATTR_NOSYSTEM: "1",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_LFS_SKIP_SMUDGE: "1",
          GIT_ALLOW_PROTOCOL: "",
        },
      },
    );
    return stdout;
  }
  private async text(args: string[], cwd?: string) {
    const output = await this.run(args, cwd);
    const text = output.toString();
    if (!Buffer.from(text).equals(output)) throw new Error("invalid_git_name");
    return text.replace(/\r?\n$/, "");
  }
  private async staged(cwd = this.root) {
    const rows = await this.text(["ls-files", "--stage", "-z"], cwd);
    const paths = new Set<string>();
    const links = new Map<string, string>();
    for (const row of rows.split("\0")) {
      if (!row) continue;
      const split = row.indexOf("\t");
      const path = row.slice(split + 1);
      const match = /^(100644|100755|120000|160000) ([0-9a-f]+) 0$/.exec(row.slice(0, split));
      if (!match?.[2] || !validPath(path)) throw new Error("unsupported");
      // A gitlink is an index entry, never a blob or a directory to copy recursively.
      if (match[1] === "160000") links.set(path, match[2]);
      else paths.add(path);
    }
    return { paths, links, digest: createHash("sha256").update(rows).digest("hex") };
  }
  async branches() {
    await identity(join(this.root, ".git"));
    const refs = (await this.text(["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]))
      .split(/\r?\n/)
      .filter(Boolean);
    const head = await control(join(this.root, ".git", "HEAD"));
    const current = head.startsWith("ref: refs/heads/") ? head.slice(16) : undefined;
    return { branches: refs, current, unavailable: !!current && !refs.includes(current) };
  }
  async describe(base?: string, baseCommit?: string) {
    const meta = join(this.root, ".git");
    const info = await stat(meta);
    if (!info) {
      if (
        base ||
        ((await stat(join(this.root, "HEAD"))) &&
          (await stat(join(this.root, "objects"))) &&
          (await stat(join(this.root, "refs"))))
      )
        throw new Error("unsupported");
      return;
    }
    await identity(meta);
    if (keyForRoot(await this.text(["rev-parse", "--show-toplevel"])) !== keyForRoot(this.root))
      throw new Error("unsupported");
    if ((await paused(meta)) || (await stat(join(meta, "info", "sparse-checkout"))))
      throw new Error("unsupported");
    for (const name of [
      "worktrees",
      "refs",
      "refs/heads",
      "refs/heads/olivercode",
      "info",
      "objects",
    ])
      if (await stat(join(meta, name))) await identity(join(meta, name));
    const refs = (await this.text(["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]))
      .split(/\r?\n/)
      .filter(Boolean);
    if (baseCommit && (!base || !oid.test(baseCommit))) throw new Error("invalid_base");
    if (base && !baseCommit && !refs.includes(base)) throw new Error("invalid_base");
    const head = await control(join(meta, "HEAD"));
    const current = head.startsWith("ref: refs/heads/") ? head.slice(16) : undefined;
    const { paths, links } = await this.staged();
    const commit =
      !base && current && !refs.includes(current)
        ? undefined
        : await this.text([
            "rev-parse",
            "--verify",
            baseCommit
              ? `${baseCommit}^{commit}`
              : base
                ? `refs/heads/${base}^{commit}`
                : "HEAD^{commit}",
          ]);
    if (baseCommit && commit !== baseCommit) throw new Error("invalid_base");
    if (commit && !oid.test(commit)) throw new Error("unsupported");
    const files: GitFile[] = [];
    const modules = new Set<string>();
    if (commit) {
      for (const row of (await this.text(["ls-tree", "-rlz", commit])).split("\0")) {
        if (!row) continue;
        const split = row.indexOf("\t");
        const path = row.slice(split + 1);
        const [mode, kind, id, bytes] = row.slice(0, split).split(/ +/);
        if (mode === "160000" && kind === "commit" && id && oid.test(id) && validPath(path)) {
          if (!base && links.get(path) !== id) throw new Error("unsupported");
          modules.add(path);
          continue;
        }
        if (
          !mode ||
          !["100644", "100755", "120000"].includes(mode) ||
          kind !== "blob" ||
          !id ||
          !oid.test(id) ||
          !validPath(path) ||
          !Number.isSafeInteger(Number(bytes))
        )
          throw new Error("unsupported");
        files.push({ path, mode, oid: id, size: Number(bytes) });
      }
    }
    // Newly staged or replaced gitlinks do not describe a reproducible parent baseline.
    if (!base && modules.size !== links.size) throw new Error("unsupported");
    let exclude: string | undefined;
    const ignore = join(meta, "info", "exclude");
    if (await stat(ignore)) exclude = await control(ignore);
    return { current, branches: refs, commit, paths, files, exclude, modules };
  }
  async add(tree: Worktree, workDir: string) {
    for (const folder of ["refs/heads", "logs/refs/heads"]) {
      let path = join(this.root, ".git");
      for (const part of [...folder.split("/"), ...tree.branch.split("/").slice(0, -1)]) {
        path = join(path, part);
        if (!(await stat(path))) break;
        await identity(path);
      }
    }
    await this.run([
      "worktree",
      "add",
      "--quiet",
      "--lock",
      "--reason",
      tree.branch,
      "--no-track",
      "--no-checkout",
      "-b",
      tree.branch,
      workDir,
      tree.commit,
    ]);
    await this.verify(tree, workDir, true);
    await this.run(["read-tree", "--reset", tree.commit], workDir);
    tree.index = (await this.staged(workDir)).digest;
  }
  async blob(file: GitFile) {
    const data = await this.run(["cat-file", "blob", file.oid], this.root, file.size + 1024);
    if (data.length !== file.size) throw new Error("incomplete_blob");
    return data;
  }
  private async branchStamp(tree: Worktree) {
    const ref = join(this.root, ".git", "refs", "heads", tree.branch);
    try {
      await identity(dirname(ref));
      if ((await control(ref)) !== tree.commit) return;
      return fingerprint(await lstat(native(ref), { bigint: true }));
    } catch {
      // Packed refs and non-file ref backends have no durable file identity.
    }
  }
  async verify(tree: Worktree, workDir: string, registering = false, actual = workDir) {
    const meta = join(this.root, ".git");
    const repository = await identity(meta);
    if (!registering && tree.repository !== repository) throw new Error("invalid_worktree");
    const parent = join(meta, "worktrees");
    await identity(parent);
    const pointer = await control(join(actual, ".git"));
    if (!pointer.startsWith("gitdir: ")) throw new Error("invalid_worktree");
    const admin = resolve(workDir, pointer.slice(8));
    const id = await identity(admin);
    if (
      keyForRoot(dirname(admin)) !== keyForRoot(parent) ||
      (!registering && (tree.admin !== basename(admin) || tree.identity !== id)) ||
      keyForRoot(resolve(admin, await control(join(admin, "gitdir")))) !==
        keyForRoot(join(workDir, ".git")) ||
      keyForRoot(resolve(admin, await control(join(admin, "commondir")))) !== keyForRoot(meta)
    )
      throw new Error("invalid_worktree");
    if (registering) {
      if (
        (await control(join(admin, "locked"))) !== tree.branch ||
        (await control(join(admin, "HEAD"))) !== `ref: refs/heads/${tree.branch}`
      )
        throw new Error("invalid_worktree");
      tree.admin = basename(admin);
      tree.identity = id;
      tree.repository = repository;
      tree.refStamp = await this.branchStamp(tree);
    }
    return admin;
  }
  async relocate(tree: Worktree, workDir: string, old: string) {
    if (
      !tree.admin ||
      !tree.identity ||
      (await identity(join(this.root, ".git"))) !== tree.repository
    )
      throw new Error("invalid_worktree");
    const file = join(workDir, ".git");
    const pointer = await control(file);
    const admin = join(this.root, ".git", "worktrees", tree.admin);
    if (
      !pointer.startsWith("gitdir: ") ||
      (await identity(admin)) !== tree.identity ||
      keyForRoot(resolve(admin, await control(join(admin, "gitdir")))) !== keyForRoot(file) ||
      keyForRoot(resolve(admin, await control(join(admin, "commondir")))) !==
        keyForRoot(join(this.root, ".git"))
    )
      throw new Error("invalid_worktree");
    const from = keyForRoot(resolve(workDir, pointer.slice(8)));
    if (from === keyForRoot(admin)) return;
    if (
      from !== keyForRoot(join(old, ".git", "worktrees", tree.admin)) ||
      (await stat(join(old, ".git")))
    )
      throw new Error("invalid_worktree");
    const temp = join(workDir, `.git-${basename(tree.branch)}`);
    const handle = await open(native(temp), "wx", 0o600);
    try {
      try {
        await handle.writeFile(`gitdir: ${admin.split("\\").join("/")}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      if ((await control(file)) !== pointer || (await identity(admin)) !== tree.identity)
        throw new Error("invalid_worktree");
      await rename(native(temp), native(file));
      await syncDir(workDir);
    } finally {
      await rm(native(temp), { force: true });
    }
  }
  async mayRemove(tree: Worktree, workDir: string, actual = workDir) {
    const admin = await this.verify(tree, workDir, !tree.admin, actual);
    const lock = join(admin, "locked");
    if ((await paused(admin)) || ((await stat(lock)) && (await control(lock)) !== tree.branch))
      throw new Error("unsaved_copy");
    return admin;
  }
  async changed(tree: Worktree, workDir: string) {
    const admin = await this.verify(tree, workDir);
    return (
      (await paused(admin)) ||
      (await control(join(admin, "HEAD"))) !== `ref: refs/heads/${tree.branch}` ||
      (await this.staged(workDir)).digest !== tree.index ||
      (await this.text(["rev-parse", "--verify", "HEAD"], workDir)) !== tree.commit
    );
  }
  async remove(tree: Worktree, workDir: string, actual: string) {
    if (tree.repository && (await identity(join(this.root, ".git"))) !== tree.repository)
      throw new Error("invalid_worktree");
    if (!tree.admin || (await stat(join(this.root, ".git", "worktrees", tree.admin)))) {
      const admin = await this.mayRemove(tree, workDir, actual);
      if (await stat(join(admin, "locked"))) await this.run(["worktree", "unlock", "--", workDir]);
      if ((await stat(workDir)) || (await identity(admin)) !== tree.identity)
        throw new Error("invalid_worktree");
      await this.run(["worktree", "remove", "--force", "--", workDir]);
    }
    // A branch can have moved, been reused or be checked out elsewhere.
    // Only delete the initial ref, with compare-and-swap, if another ref
    // still contains its commit. Failure leaves the branch in place.
    const ref = `refs/heads/${tree.branch}`;
    try {
      const rows = await this.text([
        "for-each-ref",
        "--contains",
        tree.commit,
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ]);
      if (!rows.split(/\r?\n/).some((r) => r && r !== ref)) return;
      const active = await this.text(["worktree", "list", "--porcelain", "-z"]);
      if (
        active.split("\0").includes(`branch ${ref}`) ||
        !tree.refStamp ||
        (await this.branchStamp(tree)) !== tree.refStamp
      )
        return;
      await this.run(["update-ref", "--no-deref", "-d", ref, tree.commit]);
    } catch {
      // Removing a private directory never requires deleting its branch.
    }
  }
}
