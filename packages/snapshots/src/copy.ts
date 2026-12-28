import { randomUUID } from "node:crypto";
import { type BigIntStats, constants, realpathSync, statSync } from "node:fs";
import fs, {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rmdir,
  statfs,
  symlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setImmediate as yieldIO } from "node:timers/promises";
import type { Response, SnapshotProgress } from "@olivercode/contracts";
import {
  atomicJson,
  canonical,
  host,
  inside,
  isGit,
  keyForRoot,
  localLink,
  native,
  prepareDataDir,
  retry,
  stat,
  syncDir,
  validPath,
} from "./platform.ts";
import { fingerprint, type Snapshot, same, scan } from "./scan.ts";
import { identity, Repository, type Worktree } from "./worktree.ts";

export interface CopyLocation {
  projectDir: string;
  workDir: string;
  token: string;
  baseCommit?: string;
  branchStem?: string;
  storageId?: string;
  containerId?: string;
  directoryId?: string;
  tree?: Worktree;
  approved?: [string, string][];
  approvedDirs?: string[];
  removing?: boolean;
}

export function copyDirectory(input: string, project: string) {
  if (!isAbsolute(input) || input.split(/[\\/]/).some(isGit)) throw new Error("invalid_copy_dir");
  const dir = resolve(input);
  let ancestor = dir;
  while (!statSync(native(ancestor), { throwIfNoEntry: false })) {
    if (dirname(ancestor) === ancestor) throw new Error("invalid_copy_dir");
    ancestor = dirname(ancestor);
  }
  const actual = realpathSync.native(native(ancestor));
  const root = resolve(actual, relative(ancestor, dir));
  if (root.split(/[\\/]/).some(isGit) || inside(project, root) || inside(root, project))
    throw new Error("overlapping_data");
  return { root, ancestor: actual };
}

function collisionGuard() {
  const seen = new Map<string, string>();
  return (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join("/");
      const key = name.normalize("NFC").toLowerCase();
      if (seen.has(key) && seen.get(key) !== name) throw new Error("unsupported");
      seen.set(key, name);
    }
  };
}

type Options = Extract<Response, { type: "copy_options" }>;
async function inventory(
  project: string,
  dir: string,
  git: string,
  max: number,
  base?: string,
  signal?: AbortSignal,
  baseCommit?: string,
) {
  const { ancestor } = copyDirectory(dir, project);
  const repo = new Repository(git, project);
  const source = await repo.describe(base, baseCommit);
  const include = base ? new Set(source?.files.map((f) => f.path)) : source?.paths;
  const dirs: string[] = [];
  const files: { path: string; info: BigIntStats }[] = [];
  const snapshot: Snapshot = { id: randomUUID(), files: [], skipped: [] };
  if (!base) {
    for await (const _ of scan(
      project,
      max,
      snapshot,
      !host.windows,
      {
        signal,
        include,
        exclude: source?.exclude,
        onDirectory: (path) => dirs.push(path),
      },
      undefined,
      undefined,
      (path, info) => files.push({ path, info }),
    )) {
    }
  }
  const skipped = snapshot.skipped.filter((s) => s.path !== ".git" || !source);
  const leftOut = new Set<string>();
  for (const { path, reason } of skipped) {
    if (reason === "too_large") throw new Error("too_large");
    if (reason !== "ignored" || path.split("/").some(isGit)) throw new Error("unsupported");
    if (!path.includes("/")) leftOut.add(path);
  }
  const check = collisionGuard();
  let bytes = 0;
  for (const path of dirs) check(path);
  for (const file of files) {
    check(file.path);
    if (file.info.isSymbolicLink()) {
      const src = join(project, file.path);
      if (!localLink(project, src, await readlink(native(src), { encoding: "buffer" })))
        throw new Error("unsupported");
    }
    bytes += Number(file.info.size);
  }
  if (base)
    for (const file of source?.files ?? []) {
      check(file.path);
      if (file.size > max) throw new Error("too_large");
      if (file.mode === "120000" && host.windows) throw new Error("unsupported");
      bytes += file.size;
    }
  const space = await statfs(native(ancestor), { bigint: true });
  if (space.bavail * space.bsize < BigInt(bytes)) throw new Error("no_space");
  return { source, repo, dirs, files, include: [...(include ?? [])], leftOut: [...leftOut] };
}

// A draft is only a candidate. Re-read both sides, including paths omitted by
// a previous ignore file. Never assume an unchanged HEAD means clean files.
export async function reusableDraft(
  location: CopyLocation,
  git: string,
  max: number,
  base: Snapshot,
) {
  const { workDir, projectDir, tree } = location;
  await verifyCopy(location, git);
  if (await copyGitChanged(location, git)) return false;
  const source = await new Repository(git, projectDir).describe();
  if (tree?.commit !== source?.commit || !!source !== !!tree) return false;
  for (const dir of [projectDir, workDir]) {
    const view: Snapshot = { id: randomUUID(), files: [], directories: [], skipped: [] };
    for await (const _ of scan(dir, max, view, !host.windows, {
      include: source?.paths,
      exclude: dir === projectDir ? source?.exclude : undefined,
      localLinksOnly: true,
    })) {
    }
    if (
      view.files.length !== base.files.length ||
      view.files.some((f, i) => f.path !== base.files[i]?.path || !same(f, base.files[i])) ||
      JSON.stringify(view.directories) !== JSON.stringify(base.directories) ||
      view.skipped.some(
        (s) => s.reason !== "ignored" || (dir === workDir && (s.path !== ".git" || !tree)),
      )
    )
      return false;
  }
  return true;
}
export async function copyOptions(
  project: string,
  dir: string,
  git: string,
  max: number,
): Promise<Options> {
  const result: Options = { type: "copy_options", available: false, git: false, branches: [] };
  try {
    result.git = !!(await stat(join(project, ".git")));
    const { source } = await inventory(project, dir, git, max);
    return {
      ...result,
      available: true,
      current: source?.current,
      branches: source?.branches ?? [],
    };
  } catch (error) {
    const reason = (error as Error).message;
    return {
      ...result,
      reason: reason === "too_large" || reason === "no_space" ? reason : "unsupported",
    };
  }
}

export async function checkContainer(location: CopyLocation) {
  const parent = dirname(location.workDir);
  if (location.storageId && (await identity(dirname(parent))) !== location.storageId)
    throw new Error("invalid_copy");
  const marker = join(parent, ".olivercode");
  const info = await stat(marker);
  if (
    !location.containerId ||
    (await identity(parent)) !== location.containerId ||
    !info?.isFile() ||
    info.nlink !== 1 ||
    info.size > 256 ||
    (await readFile(native(marker), "utf8")) !== JSON.stringify(location.token)
  )
    throw new Error("invalid_copy");
  return parent;
}
export async function verifyCopy(location: CopyLocation, git: string) {
  await checkContainer(location);
  if (!location.directoryId || (await identity(location.workDir)) !== location.directoryId)
    throw new Error("invalid_copy");
  if (location.tree)
    await new Repository(git, location.projectDir).verify(location.tree, location.workDir);
}
export async function copyGitChanged(location: CopyLocation, git: string) {
  if (!location.tree) return !!(await stat(join(location.workDir, ".git")));
  return new Repository(git, location.projectDir).changed(location.tree, location.workDir);
}

async function writeLink(root: string, local: string, target: Buffer) {
  if (!localLink(root, local, target)) throw new Error("unsupported");
  await symlink(target, native(local));
}

export async function materialize(
  location: CopyLocation,
  git: string,
  max: number,
  base: string | undefined,
  signal: AbortSignal,
  checkpoint: () => void,
  progress: (step: SnapshotProgress) => void,
) {
  const { projectDir, workDir } = location;
  const container = dirname(workDir);
  const dir = dirname(container);
  const plan = await inventory(projectDir, dir, git, max, base, signal, location.baseCommit);
  signal.throwIfAborted();
  if (keyForRoot(await prepareDataDir(dir, projectDir)) !== keyForRoot(dir))
    throw new Error("invalid_copy_dir");
  location.storageId = await identity(dir);
  await mkdir(native(container), { mode: 0o700 });
  location.containerId = await identity(container);
  checkpoint();
  await atomicJson(join(container, ".olivercode"), location.token);
  await mkdir(native(workDir), { mode: 0o700 });
  location.directoryId = await identity(workDir);
  const { source, repo } = plan;
  if (source?.commit) {
    const stem = location.branchStem;
    if (
      stem &&
      (!validPath(stem, "win32") ||
        !/^[\p{L}\p{N}_-][\p{L}\p{N}._/-]*$/u.test(stem) ||
        stem.startsWith("-") ||
        stem.includes("..") ||
        stem.split("/").some((p) => p.startsWith(".") || p.endsWith(".lock")))
    )
      throw new Error("invalid_base");
    const branch = stem ? `${stem}-${location.token.slice(0, 8)}` : `olivercode/${location.token}`;
    location.tree = { branch, commit: source.commit };
  }
  checkpoint();
  if (location.tree) {
    await repo.add(location.tree, workDir);
    checkpoint();
  }
  const step: SnapshotProgress = { phase: "before", files: 0, bytes: 0, cached: 0, done: false };
  let last = 0;
  function report(bytes: number) {
    step.bytes += bytes;
    step.files++;
    if (Date.now() - last >= 100) {
      progress({ ...step });
      last = Date.now();
    }
  }
  const checked = async (path: string) => {
    signal.throwIfAborted();
    if ((await identity(workDir)) !== location.directoryId) throw new Error("invalid_copy");
    if (keyForRoot(await canonical(dirname(path))) !== keyForRoot(dirname(path)))
      throw new Error("unsafe_parent");
  };
  for (const name of plan.dirs) {
    const dest = join(workDir, name);
    await checked(dest);
    await mkdir(native(dest), { mode: 0o700 });
  }
  const copyOne = async ({ path, info }: (typeof plan.files)[number]) => {
    const dest = join(workDir, path);
    const src = join(projectDir, path);
    await checked(dest);
    const verify = async () => {
      if (keyForRoot(await canonical(dirname(src))) !== keyForRoot(dirname(src)))
        throw new Error("unsafe_parent");
      const actual = await lstat(native(src), { bigint: true });
      if (
        actual.dev !== info.dev ||
        actual.ino !== info.ino ||
        actual.ctimeNs !== info.ctimeNs ||
        actual.mtimeNs !== info.mtimeNs ||
        actual.size !== info.size
      )
        throw new Error("source_changed");
    };
    await verify();
    if (info.isSymbolicLink())
      await writeLink(workDir, dest, await readlink(native(src), { encoding: "buffer" }));
    else {
      await retry(() =>
        copyFile(native(src), native(dest), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE),
      );
      await checked(dest);
      const handle = await open(native(dest), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stored = await handle.stat();
        if (!stored.isFile() || stored.nlink !== 1 || BigInt(stored.size) !== info.size)
          throw new Error("source_changed");
        if (host.posixMode && (stored.mode & 0o777) !== Number(info.mode & 0o777n))
          await handle.chmod(Number(info.mode & 0o777n));
        if (host.posixMode) await handle.datasync();
      } finally {
        await handle.close();
      }
    }
    await verify();
    report(Number(info.size));
  };
  // Limit pending file handles and let writes already in progress close
  // before a failed or cancelled build can be reclaimed.
  for (let i = 0; i < plan.files.length; i += 16) {
    const results = await Promise.allSettled(plan.files.slice(i, i + 16).map(copyOne));
    for (const item of results) if (item.status === "rejected") throw item.reason;
  }
  if (base)
    for (const file of source?.files ?? []) {
      const dest = join(workDir, file.path);
      signal.throwIfAborted();
      const data = await repo.blob(file);
      let parent = workDir;
      for (const part of file.path.split("/").slice(0, -1)) {
        const child = join(parent, part);
        await checked(child);
        const info = await stat(child);
        if (!info) await mkdir(native(child), { mode: 0o700 });
        else if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("unsafe_parent");
        parent = child;
      }
      await checked(dest);
      if (file.mode === "120000") await writeLink(workDir, dest, data);
      else {
        const handle = await open(native(dest), "wx", file.mode === "100755" ? 0o755 : 0o644);
        try {
          await handle.writeFile(data);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
      report(file.size);
    }
  await verifyCopy(location, git);
  await syncDir(workDir);
  await syncDir(container);
  signal.throwIfAborted();
  progress({ ...step, done: true });
  return {
    base: base ?? source?.current ?? source?.commit,
    include: plan.include,
    leftOut: plan.leftOut,
  };
}

export async function copyBytes(root: string) {
  let bytes = 0,
    visited = 0;
  async function visit(dir: string) {
    await identity(dir);
    for (const name of await readdir(native(dir))) {
      if (++visited % 128 === 0) await yieldIO();
      const path = join(dir, name);
      const info = await lstat(native(path));
      if (info.isDirectory() && !info.isSymbolicLink()) await visit(path);
      else bytes += info.size;
    }
  }
  await visit(root);
  return bytes;
}

export async function relocateCopy(location: CopyLocation, git: string, project: string) {
  if (!location.tree) return;
  await checkContainer(location);
  if ((await identity(location.workDir)) !== location.directoryId) throw new Error("invalid_copy");
  await new Repository(git, project).relocate(location.tree, location.workDir, location.projectDir);
}
// An explicit discard covers only entries present when it was requested.
// A new file in a partially deleted directory must survive a later restart.
async function sealDiscard(location: CopyLocation) {
  const files: [string, string][] = [];
  const dirs: string[] = [];
  async function visit(dir: string, prefix: string) {
    const id = await identity(dir);
    if (id.split(":")[0] !== location.directoryId?.split(":")[0])
      throw new Error("directory_changed");
    for (const name of await readdir(native(dir))) {
      if ((await identity(dir)) !== id) throw new Error("directory_changed");
      const path = join(dir, name);
      const info = await lstat(native(path), { bigint: true });
      if (info.isDirectory() && !info.isSymbolicLink()) {
        dirs.push(prefix + name);
        await visit(path, `${prefix}${name}/`);
      } else files.push([prefix + name, fingerprint(info)]);
    }
  }
  await visit(location.workDir, "");
  location.approved = files;
  location.approvedDirs = dirs;
}

interface Approval {
  files: Map<string, string>;
  directories?: Set<string>;
}
async function erase(dir: string, approval: Approval | undefined, verifyOnly = false, prefix = "") {
  const id = await identity(dir);
  for (const name of await readdir(native(dir))) {
    if ((await identity(dir)) !== id) throw new Error("directory_changed");
    const path = join(dir, name);
    const info = await lstat(native(path));
    if (info.isDirectory() && !info.isSymbolicLink()) {
      if (approval?.directories && !approval.directories.has(prefix + name))
        throw new Error("unsaved_copy");
      if ((await identity(path)).split(":")[0] !== id.split(":")[0])
        throw new Error("directory_changed");
      await erase(path, approval, verifyOnly, `${prefix}${name}/`);
    } else
      await retry(async () => {
        if ((await identity(dir)) !== id) throw new Error("directory_changed");
        if (
          approval &&
          approval.files.get(prefix + name) !==
            fingerprint(await lstat(native(path), { bigint: true }))
        )
          throw new Error("unsaved_copy");
        if (!verifyOnly) {
          await fs.unlink(native(path));
        }
      });
  }
  if (!verifyOnly)
    await retry(async () => {
      if ((await identity(dir)) !== id) throw new Error("directory_changed");
      await rmdir(native(dir));
    });
}

// Moving into a private sibling detaches the directory from all normal
// clients before deletion. If interrupted, only that same directory identity
// can be resumed. Never ask Git to recursively delete any working files.
export async function disposeCopy(
  location: CopyLocation,
  git: string,
  checkpoint?: () => void,
  guard?: () => void,
) {
  const { workDir, tree, projectDir } = location;
  const container = dirname(workDir);
  if (location.storageId && (await identity(dirname(container))) !== location.storageId)
    throw new Error("invalid_copy");
  if (!(await stat(container))) {
    if (location.removing) return;
    throw new Error("invalid_copy");
  }
  if ((await identity(container)) !== location.containerId) throw new Error("invalid_copy");
  if (!(await stat(join(container, ".olivercode")))) {
    if (!location.removing && location.directoryId) throw new Error("invalid_copy");
    await rmdir(native(container)); // interrupted before the first or after the last file
    return;
  }
  await checkContainer(location);
  const trash = join(container, "discarded");
  const repo = new Repository(git, projectDir);
  if (await stat(workDir)) {
    if (!location.directoryId) {
      await rmdir(native(workDir));
    } else {
      if ((await identity(workDir)) !== location.directoryId || (await stat(trash)))
        throw new Error("invalid_copy");
      const pointer = join(workDir, ".git");
      if (tree && (tree.admin || (await stat(pointer)))) {
        await repo.mayRemove(tree, workDir);
        if (location.approved) {
          if (tree.admin && (await repo.changed(tree, workDir))) throw new Error("unsaved_copy");
          location.approved.push([
            ".git",
            fingerprint(await lstat(native(pointer), { bigint: true })),
          ]);
        }
      } else if (await stat(pointer)) throw new Error("foreign_repository");
      if (location.removing && location.approved)
        await erase(
          workDir,
          {
            files: new Map(location.approved),
            directories: location.approvedDirs && new Set(location.approvedDirs),
          },
          true,
        );
      if (!location.approved) await sealDiscard(location);
      location.removing = true;
      checkpoint?.();
      await retry(async () => {
        await checkContainer(location);
        if ((await identity(workDir)) !== location.directoryId || (await stat(trash)))
          throw new Error("invalid_copy");
        guard?.();
        await rename(native(workDir), native(trash));
      });
      await syncDir(container);
    }
  }
  if (await stat(trash)) {
    if ((await identity(trash)) !== location.directoryId || (await stat(workDir)))
      throw new Error("invalid_copy");
    const approval = location.approved && {
      files: new Map(location.approved),
      directories: location.approvedDirs && new Set(location.approvedDirs),
    };
    // Revalidate everything before deleting the first file or unregistering
    // Git. A previous attempt may have stopped before the directory moved.
    if (approval) await erase(trash, approval, true);
    guard?.();
    if (tree?.admin || (tree && (await stat(join(trash, ".git")))))
      await repo.remove(tree, workDir, trash);
    // Normal clients have no access to the renamed directory. During the
    // traversal check file and parent identities, without rescanning the DB.
    await erase(trash, approval);
  }
  await checkContainer(location);
  guard?.();
  await fs.unlink(native(join(container, ".olivercode")));
  await rmdir(native(container));
  await syncDir(dirname(container));
}
