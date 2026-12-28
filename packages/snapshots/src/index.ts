import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rmdir, symlink, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Change, Changes, FileDiff, PutBackFile, UndoCandidate } from "@olivercode/contracts";
import { z } from "zod";
import { ObjectStore } from "./git.ts";
import {
  atomicJson,
  canCreateLinks,
  canonical,
  host,
  keyForRoot,
  localLink,
  localNtfsDevice,
  native,
  physicalPath,
  prepareDataDir,
  retry,
  stat,
  syncDir,
  validPath,
} from "./platform.ts";
import {
  blobId,
  blocked,
  type CaptureOptions,
  type Item,
  inspect,
  Snapshot,
  same,
  scan,
} from "./scan.ts";
import { installSeed, removeEmptySeedDirs, type Seed } from "./seed.ts";
import { identity } from "./worktree.ts";

export * from "./copy.ts";
export * from "./copy-care.ts";
export * from "./repositories.ts";
export type { CaptureOptions, Seed, Snapshot };

export { canonical, keyForRoot, physicalPath, prepareDataDir, validPath };

function index(s: Snapshot) {
  return new Map(s.files.map((item) => [item.path, item]));
}
export function compare(before: Snapshot, after: Snapshot): Changes {
  const skipped = [
    ...new Map(
      [...before.skipped, ...after.skipped].map((s) => [`${s.path}\0${s.reason}`, s]),
    ).values(),
  ];
  const left = index(before),
    right = index(after);
  const paths = [...new Set([...left.keys(), ...right.keys()])].filter(
    (path) => !blocked(skipped, path) && !same(left.get(path), right.get(path)),
  );
  const removed = new Map<string, string[]>();
  for (const path of paths) {
    const item = left.get(path);
    if (item && !right.has(path)) {
      const matches = removed.get(item.oid) ?? [];
      matches.push(path);
      removed.set(item.oid, matches);
    }
  }
  const paired = new Set<string>();
  const changes: Change[] = [];
  for (const path of paths) {
    const item = right.get(path);
    let previous = left.get(path);
    const oldPath = !previous && item ? removed.get(item.oid)?.pop() : undefined;
    if (oldPath) {
      paired.add(oldPath);
      previous = left.get(oldPath);
    }
    changes.push({
      path,
      oldPath,
      kind: oldPath ? "renamed" : !previous ? "added" : !item ? "deleted" : "modified",
      fingerprint: JSON.stringify([oldPath, previous?.oid, previous?.mode, item?.oid, item?.mode]),
      beforeMode: previous?.mode,
      afterMode: item?.mode,
      binary: Boolean(previous?.binary || item?.binary),
    });
  }
  return {
    skipped,
    changes: changes.filter((c) => !paired.has(c.path)).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

function pathsOf(change: Change) {
  return change.oldPath ? [change.oldPath, change.path] : [change.path];
}

function assess(target: Snapshot, expected: Snapshot, backup: Snapshot, paths: string[]) {
  const current = index(backup),
    baseline = index(expected),
    desired = index(target);
  const touched = new Set(paths);
  const preservedDirs = new Set<string>();
  const spellings = new Map<string, string>();
  const fold = (name: string) => name.normalize("NFC").toLowerCase();
  for (const item of [...backup.files, ...backup.skipped]) {
    if (!touched.has(item.path)) {
      spellings.set(fold(item.path), item.path);
      for (const parent of pathsToParents(item.path)) {
        preservedDirs.add(parent);
        spellings.set(fold(parent), parent);
      }
    }
  }
  const parents = new Set(paths.flatMap(pathsToParents));
  for (const dir of backup.directories ?? []) {
    if (!parents.has(dir)) {
      preservedDirs.add(dir);
      spellings.set(fold(dir), dir);
      for (const part of pathsToParents(dir)) preservedDirs.add(part);
    }
  }
  const outputs = new Map<string, string>();
  for (const path of paths) {
    if (!desired.has(path)) continue;
    for (const name of [path, ...pathsToParents(path)]) {
      const original = outputs.get(fold(name));
      outputs.set(fold(name), original === undefined || original === name ? name : "");
    }
  }
  const modified = new Set<string>(),
    unsafe = new Set<string>();
  for (const path of paths) {
    if (!same(baseline.get(path), current.get(path))) modified.add(path);
    if (
      (desired.has(path) &&
        [path, ...pathsToParents(path)].some((p) => outputs.get(fold(p)) !== p)) ||
      [path, ...pathsToParents(path)].some(
        (p) => spellings.has(fold(p)) && spellings.get(fold(p)) !== p,
      ) ||
      (host.windows &&
        current.has(path) &&
        (current.get(path)?.mode === "120000" ||
          !((current.get(path)?.permissions ?? 0) & 0o200))) ||
      blocked(backup.skipped, path) ||
      pathsToParents(path).some((p) => current.has(p) && !touched.has(p)) ||
      (desired.has(path) && preservedDirs.has(path))
    )
      unsafe.add(path);
  }
  return { modified, unsafe };
}

// Each successful selection advances just those paths. A later edit can
// therefore restore even a file that changed back to its initial value.
export function advanceCopy(base: Snapshot, applied: { paths: string[]; target: Snapshot }[]) {
  const state = index(base);
  for (const { paths, target } of applied) {
    const incoming = index(target);
    for (const path of paths) {
      const item = incoming.get(path);
      if (item) state.set(path, item);
      else state.delete(path);
    }
  }
  return { ...base, initial: base, files: [...state.values()] };
}

type CopyCheckpoint = ReturnType<typeof advanceCopy>;
export function copyChanges(expected: CopyCheckpoint, target: Snapshot) {
  const result = compare(expected, target);
  // Already returned edits remain visible. If the original subsequently
  // diverges, another put must ask before replacing those files again.
  const covered = new Set(result.changes.flatMap(pathsOf));
  for (const change of compare(expected.initial, target).changes)
    if (!pathsOf(change).some((path) => covered.has(path))) result.changes.push(change);
  result.changes.sort((a, b) => (a.path < b.path ? -1 : 1));
  return result;
}
export function putBackPreview(expected: CopyCheckpoint, target: Snapshot, original: Snapshot) {
  const { changes, skipped } = copyChanges(expected, target);
  const { modified, unsafe } = assess(target, expected, original, changes.flatMap(pathsOf));
  const desired = index(target),
    current = index(original);
  const files: PutBackFile[] = changes.map((change) => {
    const paths = pathsOf(change);
    const sameContent = paths.every((p) => !unsafe.has(p) && same(desired.get(p), current.get(p)));
    return {
      change,
      same: sameContent,
      conflict: !sameContent && paths.some((p) => unsafe.has(p) || modified.has(p)),
    };
  });
  return { files, skipped: skipped.filter((s) => s.path !== ".git") };
}

const journalSchema = z.object({
  id: z.uuid(),
  operation: z.string(),
  backup: z.uuid(),
  target: z.uuid(),
  paths: z.array(z.string().refine(validPath)),
  selection: z.array(z.string().refine(validPath)).optional(),
  total: z.int().nonnegative().optional(),
  seedDirs: z.array(z.string().refine(validPath)).optional(),
  createdDirs: z.array(z.string().refine(validPath)).optional(),
  completeCopy: z.boolean().optional(),
  written: z.int().nonnegative().optional(),
  rootIdentity: z.string().optional(),
});
export type Journal = z.infer<typeof journalSchema>;
export interface SnapshotOptions {
  root: string;
  dataDir: string;
  gitPath: string;
  maxBytes?: number;
  requireCanonical?: boolean;
  include?: ReadonlySet<string>;
  // Called after each durable replacement. Tests use this to simulate power loss.
  afterFile?: (path: string) => void;
}
export interface SnapshotRange {
  before: string;
  after: string;
  undonePaths?: string[];
}
export interface RestoreOptions {
  operation?: string;
  overwrite?: string[];
  // Physical paths are used to replay an exact backup. A logical selection
  // expands both sides of a rename together for the original undo.
  paths?: string[];
  selection?: string[];
  seedDirs?: string[];
  progress?: CaptureOptions["onProgress"];
  include?: ReadonlySet<string>;
  completeCopy?: boolean;
  renames?: [string, string][];
  onApplied?: (journal: Journal, direction: "finish" | "rollback") => void;
}
export type RestoreResult =
  { status: "conflict"; conflicts: string[] } | { status: "done"; journal: Journal };

function storageDirectory(data: string, root: string) {
  const key = createHash("sha256").update(keyForRoot(root)).digest("hex");
  return join(data, key);
}
export class Snapshots {
  readonly root: string;
  readonly directory: string;
  private readonly store: ObjectStore;
  private readonly journalPath: string;
  private readonly options: SnapshotOptions;
  private readonly max: number;
  private busy = false;
  private links = true;
  private ntfsDevice?: bigint;
  private constructor(root: string, data: string, options: SnapshotOptions) {
    this.root = root;
    this.directory = data;
    this.options = options;
    this.max = options.maxBytes ?? 16 * 1024 * 1024;
    this.store = new ObjectStore(options.gitPath, data, root);
    this.journalPath = join(data, "restore.json");
  }
  static async open(options: SnapshotOptions) {
    const root = await canonical(options.root);
    if (options.requireCanonical && keyForRoot(root) !== keyForRoot(options.root))
      throw new Error("root_changed");
    const data = await prepareDataDir(options.dataDir, root);
    const snapshots = new Snapshots(root, storageDirectory(data, root), options);
    await snapshots.store.init();
    snapshots.links = await canCreateLinks(snapshots.directory);
    snapshots.ntfsDevice = await localNtfsDevice(root);
    return snapshots;
  }
  static async archived(options: SnapshotOptions) {
    const directory = storageDirectory(options.dataDir, options.root);
    const empty = join(directory, "empty");
    for (const path of [directory, empty, join(directory, "objects.git")]) {
      if (
        !(await stat(path))?.isDirectory() ||
        keyForRoot(await canonical(path)) !== keyForRoot(path)
      )
        throw new Error("unsafe_snapshot_directory");
    }
    return new Snapshots(empty, directory, options);
  }
  private async exclusive<T>(fn: () => Promise<T>) {
    if (this.busy) throw new Error("snapshot_busy");
    this.busy = true;
    try {
      if (keyForRoot(await canonical(this.root)) !== keyForRoot(this.root))
        throw new Error("root_changed");
      return await fn();
    } finally {
      this.busy = false;
    }
  }
  async rebuildCopy(id: string, directoryId: string, guard: () => void) {
    return this.exclusive(async () => {
      const snapshot = await this.get(id);
      const verify = async () => {
        guard();
        if ((await identity(this.root)) !== directoryId) throw new Error("invalid_copy");
      };
      for (const dir of snapshot.directories ?? []) {
        await verify();
        await this.parents(`${dir}/check`, true);
      }
      for (const item of snapshot.files) {
        await verify();
        const parent = await this.parents(item.path, true);
        if (!parent) throw new Error("unsafe_parent");
        const local = join(this.root, item.path);
        const current = await inspect(local, item.path, this.max);
        if (current) {
          if (!same(current.item, item)) throw new Error("source_changed");
          continue;
        }
        const bytes = await this.blob(item);
        await verify();
        if (!(await this.parents(item.path, false))) throw new Error("unsafe_parent");
        if (item.mode === "120000") {
          if (!localLink(this.root, local, bytes)) throw new Error("unsupported");
          await symlink(bytes, native(local));
        } else {
          const out = await open(native(local), "wx", 0o600);
          try {
            await out.writeFile(bytes);
            if (host.posixMode)
              await out.chmod(item.permissions ?? (item.mode === "100755" ? 0o755 : 0o644));
            await out.sync();
          } finally {
            await out.close();
          }
        }
        await syncDir(parent);
        this.options.afterFile?.(item.path);
      }
      await verify();
      const actual = await this.view({
        include: new Set(snapshot.files.map((f) => f.path)),
        localLinksOnly: true,
      });
      if (actual.skipped.length || compare({ ...snapshot, skipped: [] }, actual).changes.length)
        throw new Error("source_changed");
    });
  }
  async pending() {
    if (!(await stat(this.journalPath))) return;
    return journalSchema.parse(JSON.parse(await readFile(this.journalPath, "utf8")));
  }
  private manifest(id: string) {
    return join(this.directory, `${z.uuid().parse(id)}.json`);
  }
  async get(id: string) {
    const snapshot = Snapshot.parse(JSON.parse(await readFile(this.manifest(id), "utf8")));
    if (snapshot.id !== id) throw new Error("invalid_manifest");
    return snapshot;
  }
  // Relocation imports only the manifests referenced by the selected
  // tasks. The old project need not be mounted, even for reading blobs.
  importStored(oldRoot: string, ids: ReadonlySet<string>) {
    return this.exclusive(async () => {
      if (!ids.size || keyForRoot(oldRoot) === keyForRoot(this.root)) return;
      const directory = storageDirectory(this.options.dataDir, oldRoot);
      const empty = join(directory, "empty");
      for (const path of [directory, empty, join(directory, "objects.git")]) {
        const info = await stat(path);
        if (!info?.isDirectory() || info.isSymbolicLink())
          throw new Error("unsafe_snapshot_directory");
      }
      const source = new Snapshots(empty, directory, this.options);
      if ((await source.pending()) || (await this.pending())) throw new Error("recovery_pending");
      const imported = new Set<string>();
      for (const id of ids) {
        const snapshot = await source.get(id);
        if (await stat(this.manifest(id))) {
          if (JSON.stringify(await this.get(id)) !== JSON.stringify(snapshot))
            throw new Error("different_manifest");
          continue;
        }
        async function* blobs() {
          for (const item of snapshot.files) {
            if (imported.has(item.oid)) continue;
            imported.add(item.oid);
            yield { ...item, data: await source.blob(item) };
          }
        }
        await this.store.save(snapshot, blobs());
        await atomicJson(this.manifest(id), snapshot);
      }
    });
  }
  private cached?: Snapshot;
  private async base() {
    if (this.cached) return this.cached;
    const pointer = join(this.directory, "latest");
    if (!(await stat(pointer))) return;
    const id = JSON.parse(await readFile(pointer, "utf8"));
    if (!(await stat(this.manifest(id)))) return;
    this.cached = await this.get(id);
    return this.cached;
  }
  private async capture(options: CaptureOptions = {}) {
    if (await this.pending()) throw new Error("recovery_pending");
    const base = await this.base();
    const next: Snapshot = { id: randomUUID(), files: [], skipped: [], directories: [] };
    const stream = scan(
      this.root,
      this.max,
      next,
      this.links,
      { include: this.options.include, ...options },
      base,
      this.ntfsDevice,
    );
    const first = await stream.next();
    let progress = first.done ? first.value : undefined;
    async function* inputs() {
      if (first.done) return;
      yield first.value;
      for (;;) {
        const step = await stream.next();
        if (step.done) {
          progress = step.value;
          return;
        }
        yield step.value;
      }
    }
    if (
      first.done &&
      base &&
      next.files.length === base.files.length &&
      next.files.every(
        (f, i) =>
          f.path === base.files[i]?.path &&
          same(f, base.files[i]) &&
          f.stamp === base.files[i]?.stamp,
      ) &&
      JSON.stringify(next.directories) === JSON.stringify(base.directories) &&
      JSON.stringify(next.skipped) === JSON.stringify(base.skipped)
    ) {
      next.id = base.id;
    } else {
      await this.store.save(next, inputs(), options.signal);
      await atomicJson(this.manifest(next.id), next);
      await atomicJson(join(this.directory, "latest"), next.id);
    }
    this.cached = next;
    if (progress) options.onProgress?.({ ...progress, done: true });
    // Callers may mutate their returned data. Never expose the cache by reference.
    return structuredClone(next);
  }
  seed(seed: Seed, signal: AbortSignal, prepared: (dirs: string[]) => void) {
    return this.exclusive(async () => {
      if (await this.pending()) throw new Error("recovery_pending");
      return installSeed(this.root, seed, this.max, signal, prepared);
    });
  }
  // Adding a repository extends the starting snapshot only under its new prefix.
  // Existing edits in sibling repositories must still show up in put-back.
  extendBaseline(before: string, addition: Snapshot, prefix: string) {
    return this.exclusive(async () => {
      const old = await this.get(before);
      if (old.files.some((f) => f.path.startsWith(prefix))) throw new Error("folder_exists");
      const next: Snapshot = {
        id: randomUUID(),
        files: [...old.files, ...addition.files.filter((f) => f.path.startsWith(prefix))],
        skipped: old.skipped,
        directories: [
          ...(old.directories ?? []),
          ...(addition.directories?.filter((d) => d.startsWith(prefix) || `${d}/` === prefix) ??
            []),
        ],
      };
      await this.store.save(next, (async function* () {})());
      await atomicJson(this.manifest(next.id), next);
      return next.id;
    });
  }
  take(options: CaptureOptions = {}) {
    return this.exclusive(() => this.capture(options));
  }
  async view(options: CaptureOptions = {}) {
    if (keyForRoot(await canonical(this.root)) !== keyForRoot(this.root))
      throw new Error("root_changed");
    const snapshot: Snapshot = { id: randomUUID(), files: [], skipped: [], directories: [] };
    for await (const _ of scan(this.root, this.max, snapshot, this.links, {
      include: this.options.include,
      ...options,
    })) {
    }
    return snapshot;
  }
  async changes(before: string, after: string) {
    return this.withCounts(await this.get(before), await this.get(after));
  }
  async taskRange(turns: SnapshotRange[], path?: string) {
    const start = turns[0],
      end = turns.at(-1);
    if (!start || !end) {
      if (path !== undefined) throw new Error("unknown_change");
      return { changes: [], skipped: [] };
    }
    if (!turns.some((t) => t.undonePaths?.length)) {
      return path === undefined
        ? this.changes(start.before, end.after)
        : this.diff(start.before, end.after, path);
    }
    const before = await this.get(start.before),
      after = await this.get(end.after);
    const latest = index(after);
    const reverted = new Map<string, Item | undefined>();
    for (const turn of turns) {
      const left = await this.get(turn.before),
        right = await this.get(turn.after);
      const old = index(left);
      const done = new Set(turn.undonePaths);
      for (const change of compare(left, right).changes) {
        for (const p of pathsOf(change)) {
          if (!done.has(change.path)) reverted.delete(p);
          else if (!reverted.has(p)) reverted.set(p, old.get(p));
        }
      }
    }
    for (const [p, value] of reverted)
      if (value) latest.set(p, value);
      else latest.delete(p);
    after.files = [...latest.values()];
    const changes = compare(before, after);
    const left = index(before);
    for (const c of changes.changes) {
      if (c.binary || (path !== undefined && path !== c.path)) continue;
      const a = left.get(c.oldPath ?? c.path),
        b = latest.get(c.path);
      c.additions = 0;
      c.deletions = 0;
      if (a && b) {
        if (a.oid !== b.oid) Object.assign(c, await this.store.blobCounts(a.oid, b.oid));
      } else {
        const item = a ?? b;
        if (!item) throw new Error("invalid_manifest");
        const text = (await this.blob(item)).toString("utf8");
        const lines = text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
        if (a) c.deletions = lines;
        else c.additions = lines;
      }
    }
    if (path === undefined) return changes;
    return this.fileDiff(before, after, changes, path);
  }
  private async withCounts(before: Snapshot, after: Snapshot) {
    const result = compare(before, after);
    if (result.changes.some((c) => !c.binary)) {
      const counts = await this.store.lineCounts(before.id, after.id);
      for (const change of result.changes) {
        if (change.binary) continue;
        const lines = change.kind === "renamed" ? undefined : counts.get(change.path);
        change.additions = lines?.additions ?? 0;
        change.deletions = lines?.deletions ?? 0;
      }
    }
    return result;
  }
  async preview(
    before: string,
    after: string,
    undonePaths: string[] = [],
  ): Promise<UndoCandidate[]> {
    return this.exclusive(async () => {
      if (await this.pending()) throw new Error("recovery_pending");
      const target = await this.get(before),
        expected = await this.get(after);
      const changes = compare(target, expected).changes;
      const current: Snapshot = { id: randomUUID(), files: [], skipped: [], directories: [] };
      // Scan only. Never save a manifest, an object or a restore journal for a query.
      for await (const _file of scan(
        this.root,
        this.max,
        current,
        this.links,
        { include: this.options.include },
        await this.base(),
        this.ntfsDevice,
      )) {
      }
      const done = new Set(undonePaths);
      const { modified, unsafe } = assess(
        target,
        expected,
        current,
        changes.filter((c) => !done.has(c.path)).flatMap(pathsOf),
      );
      return changes.map((c) => {
        const undone = done.has(c.path);
        const reason = undone
          ? "already_undone"
          : pathsOf(c).some((p) => unsafe.has(p))
            ? "unsafe_path"
            : undefined;
        return {
          path: c.path,
          oldPath: c.oldPath,
          canUndo: !reason,
          modified: pathsOf(c).some((p) => modified.has(p)),
          undone,
          reason,
        };
      });
    });
  }
  // The recorded canonical root is only a lookup key. Garbage collection must
  // not depend on a removable drive or touch a replacement at the original path.
  static async cleanupStored(
    options: Pick<SnapshotOptions, "root" | "dataDir" | "gitPath">,
    keep: ReadonlySet<string>,
    before: number,
    released: ReadonlySet<string>,
  ) {
    const directory = storageDirectory(options.dataDir, options.root);
    const empty = join(directory, "empty");
    for (const path of [options.dataDir, directory, empty, join(directory, "objects.git")]) {
      const info = await stat(path);
      if (!info && (path === options.dataDir || path === directory)) return [];
      if (!info?.isDirectory() || info.isSymbolicLink())
        throw new Error("unsafe_snapshot_directory");
    }
    // GIT_WORK_TREE points to the app's own empty directory for this operation.
    const maintenance = new Snapshots(empty, directory, options);
    return maintenance.prune(keep, (id, modified) => released.has(id) || modified < before);
  }
  cleanup(keep: ReadonlySet<string>, before: number, only?: ReadonlySet<string>) {
    return this.prune(keep, (id, modified) => modified < before && (!only || only.has(id)));
  }
  private prune(keep: ReadonlySet<string>, eligible: (id: string, modified: number) => boolean) {
    return this.exclusive(async () => {
      const pending = await this.pending();
      const ids: string[] = [];
      for (const name of await readdir(this.directory)) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        if (
          !z.uuid().safeParse(id).success ||
          keep.has(id) ||
          pending?.target === id ||
          pending?.backup === id
        )
          continue;
        const info = await stat(this.manifest(id));
        if (info && eligible(id, info.mtimeMs)) ids.push(id);
      }
      if (ids.length) {
        const base = await this.base();
        if (base && ids.includes(base.id)) {
          this.cached = undefined;
          await unlink(join(this.directory, "latest"));
        }
        await this.store.drop(ids);
        for (const id of ids) await unlink(this.manifest(id));
        await syncDir(this.directory);
      }
      return ids;
    });
  }
  private async blob(item: Item) {
    const data = await this.store.blob(item.oid);
    if (blobId(data) !== item.oid) throw new Error("invalid_blob");
    return data;
  }
  async diff(before: string, after: string, path: string): Promise<FileDiff> {
    const left = await this.get(before),
      right = await this.get(after);
    return this.fileDiff(left, right, await this.withCounts(left, right), path);
  }
  private async fileDiff(
    left: Snapshot,
    right: Snapshot,
    changes: Changes,
    path: string,
  ): Promise<FileDiff> {
    const change = changes.changes.find((c) => c.path === path);
    if (!change) throw new Error("unknown_change");
    const content = async (item?: Item) =>
      item ? (await this.blob(item)).toString(change.binary ? "base64" : "utf8") : undefined;
    return {
      change,
      before: await content(index(left).get(change.oldPath ?? path)),
      after: await content(index(right).get(path)),
    };
  }
  // Roll back ONLY this delta. A second restore uses journal.backup as its
  // target, the first target as the expected state, and the same path list.
  restore(
    targetId: string,
    expectedId: string,
    options: RestoreOptions = {},
  ): Promise<RestoreResult> {
    return this.exclusive(async () => {
      const target = await this.get(targetId),
        expected = await this.get(expectedId);
      return this.restorePrepared(target, expected, options);
    });
  }
  // A single journal spans all selected turns. Each path uses its own
  // first preimage and last postimage. Manual edits between turns count
  // as conflicts even when the final file still matches the last turn.
  restoreRange(turns: SnapshotRange[], options: RestoreOptions = {}): Promise<RestoreResult> {
    return this.exclusive(async () => {
      const left = new Map<string, Item | undefined>();
      const right = new Map<string, Item | undefined>();
      const intervening = new Set<string>();
      for (const turn of turns) {
        const before = await this.get(turn.before),
          after = await this.get(turn.after);
        const done = new Set(turn.undonePaths);
        const old = index(before),
          current = index(after);
        for (const change of compare(before, after).changes) {
          if (done.has(change.path)) continue;
          for (const p of pathsOf(change)) {
            if (!left.has(p)) left.set(p, old.get(p));
            if (right.has(p) && !same(right.get(p), old.get(p))) intervening.add(p);
            right.set(p, current.get(p));
          }
        }
      }
      const make = (map: typeof left): Snapshot => ({
        id: randomUUID(),
        files: [...map.values()].filter((v): v is Item => !!v),
        skipped: [],
      });
      return this.restorePrepared(
        make(left),
        make(right),
        { ...options, paths: [...left.keys()] },
        intervening,
        true,
      );
    });
  }
  putBack(source: Snapshots, expected: CopyCheckpoint, desired: Snapshot, options: RestoreOptions) {
    return this.exclusive(async () => {
      const { changes, skipped } = copyChanges(expected, desired);
      const selection = options.selection && new Set(options.selection);
      const batch = changes.filter((c) => !selection || selection.has(c.path));
      if (selection && selection.size !== batch.length) throw new Error("invalid_selection");
      const allowed = new Set(options.overwrite);
      const paths = new Set(batch.flatMap(pathsOf));
      for (const change of batch)
        if (allowed.has(change.path) && change.oldPath) allowed.add(change.oldPath);
      const target: Snapshot = {
        id: randomUUID(),
        files: desired.files.filter((f) => paths.has(f.path)),
        skipped: [],
      };
      return this.restorePrepared(
        target,
        expected,
        {
          ...options,
          selection: undefined,
          paths: [...paths],
          overwrite: [...allowed],
          renames: batch.flatMap((c): [string, string][] =>
            c.oldPath ? [[c.oldPath, c.path]] : [],
          ),
          completeCopy: batch.length === changes.length && skipped.every((s) => s.path === ".git"),
        },
        new Set(),
        true,
        source,
      );
    });
  }
  private async restorePrepared(
    target: Snapshot,
    expected: Snapshot,
    options: RestoreOptions,
    intervening = new Set<string>(),
    synthetic = false,
    source?: Snapshots,
  ): Promise<RestoreResult> {
    const changes = compare(target, expected).changes;
    const selected = options.selection && new Set(options.selection);
    const batch = changes.filter((c) => !selected || selected.has(c.path));
    if (selected && selected.size !== batch.length) throw new Error("unknown_change");
    const allPaths = new Set(batch.flatMap(pathsOf));
    let paths = options.paths ?? [...allPaths];
    // A redo can include paths which already matched the target when the
    // first undo ran. They need no writes but still need conflict checks.
    if (
      paths.some((p) => !validPath(p) || blocked(target.skipped, p) || blocked(expected.skipped, p))
    )
      throw new Error("unsafe_path");
    const rootIdentity = await identity(this.root);
    const backup = await this.capture({
      phase: "backup",
      onProgress: options.progress,
      include: options.include ?? this.options.include,
    });
    const { modified, unsafe } = assess(target, expected, backup, paths);
    if (source) {
      const current = index(backup),
        desired = index(target);
      paths = paths.filter((p) => unsafe.has(p) || !same(current.get(p), desired.get(p)));
    }
    const allowed = new Set(options.overwrite);
    const conflicts = paths.filter(
      (p) => unsafe.has(p) || ((modified.has(p) || intervening.has(p)) && !allowed.has(p)),
    );
    if (conflicts.length) return { status: "conflict", conflicts };
    if (synthetic) {
      await this.store.save(
        target,
        (async function* () {
          if (source)
            for (const item of target.files) yield { ...item, data: await source.blob(item) };
        })(),
      );
      await atomicJson(this.manifest(target.id), target);
    }
    const previousDirs = new Set(backup.directories);
    const writes = index(target);
    const createdDirs = [
      ...new Set(paths.filter((p) => writes.has(p)).flatMap(pathsToParents)),
    ].filter((p) => !previousDirs.has(p));
    const journal: Journal = {
      id: randomUUID(),
      operation: options.operation ?? "",
      rootIdentity,
      backup: backup.id,
      target: target.id,
      selection: options.paths ? undefined : batch.map((c) => c.path),
      total: changes.length,
      seedDirs: options.seedDirs,
      completeCopy: options.completeCopy,
      written: source
        ? paths.length -
          (options.renames ?? []).filter(([a, b]) => paths.includes(a) && paths.includes(b)).length
        : undefined,
      createdDirs: createdDirs.length ? createdDirs : undefined,
      paths,
    };
    await atomicJson(this.journalPath, journal);
    await this.apply(journal, "finish", options.onApplied);
    return { status: "done", journal };
  }
  recover(direction: "finish" | "rollback", onApplied?: RestoreOptions["onApplied"]) {
    return this.exclusive(async () => {
      const journal = await this.pending();
      if (!journal) throw new Error("no_recovery");
      await this.apply(journal, direction, onApplied);
      return journal;
    });
  }
  private async apply(
    journal: Journal,
    direction: "finish" | "rollback",
    onApplied?: RestoreOptions["onApplied"],
  ) {
    const backup = index(await this.get(journal.backup));
    const target = index(await this.get(journal.target));
    const desired = direction === "finish" ? target : backup;
    const source = direction === "finish" ? backup : target;
    // File <-> directory transitions need child removals first.
    const order = [...journal.paths].sort((a, b) => {
      const writeA = desired.has(a),
        writeB = desired.has(b);
      return writeA === writeB
        ? writeA
          ? a.length - b.length
          : b.length - a.length
        : Number(writeA) - Number(writeB);
    });
    const names = new Map(
      order
        .filter((p) => desired.has(p))
        .flatMap(pathsToParents)
        .map((p) => [p.normalize("NFC").toLowerCase(), p]),
    );
    const caseDirs = order
      .filter((p) => !desired.has(p))
      .flatMap(pathsToParents)
      .filter((p) => {
        const next = names.get(p.normalize("NFC").toLowerCase());
        return next && next !== p;
      });
    let writing = false;
    for (const path of order) {
      if (journal.rootIdentity && (await identity(this.root)) !== journal.rootIdentity)
        throw new Error("root_changed");
      const to = desired.get(path);
      if (to && !writing) {
        if (caseDirs.length) await removeEmptySeedDirs(this.root, caseDirs);
        writing = true;
      }
      const parent = await this.parents(path, !!to);
      if (!parent) continue;
      const local = join(this.root, path);
      const stale = join(parent, `.olivercode-${journal.id}`);
      if (await stat(stale)) {
        if (!(await this.parents(path, false))) throw new Error("unsafe_parent");
        await unlink(native(stale));
      }
      const info = await stat(local);
      // On case-insensitive disks a previous attempt may already have
      // written the other spelling of a case-only rename.
      if (info && !to && !(await readdir(native(parent))).includes(basename(local))) {
        if (
          order.some(
            (p) =>
              desired.has(p) &&
              p.normalize("NFC").toLowerCase() === path.normalize("NFC").toLowerCase(),
          )
        )
          continue;
        throw new Error("changed_during_restore");
      }
      if (info?.isDirectory() && !info.isSymbolicLink()) {
        if (!to) continue;
        await retry(async () => {
          if (!(await this.parents(path, false))) throw new Error("unsafe_parent");
          await rmdir(native(local));
        }); // Never remove a non-empty directory.
      }
      const from = source.get(path);
      const current = (await inspect(local, path, this.max))?.item;
      if (same(current, to)) continue;
      if (!same(current, from)) throw new Error("changed_during_restore");
      if (!to)
        await retry(async () => {
          if (
            !(await this.parents(path, false)) ||
            !same((await inspect(local, path, this.max))?.item, current)
          )
            throw new Error("changed_during_restore");
          if (!(await this.parents(path, false))) throw new Error("unsafe_parent");
          await unlink(native(local));
        });
      else await this.replace(local, to, journal.id, current);
      await syncDir(parent);
      this.options.afterFile?.(path);
    }
    if (direction === "rollback" && journal.createdDirs?.length)
      await removeEmptySeedDirs(this.root, journal.createdDirs);
    if (journal.seedDirs?.length) {
      const removed = order.filter((p) => !desired.has(p));
      await removeEmptySeedDirs(
        this.root,
        journal.seedDirs.filter((dir) => removed.some((p) => p.startsWith(`${dir}/`))),
      );
    }
    onApplied?.(journal, direction);
    await unlink(this.journalPath);
    await syncDir(this.directory);
  }
  private async parents(path: string, create: boolean) {
    if (!validPath(path) || keyForRoot(await canonical(this.root)) !== keyForRoot(this.root))
      throw new Error("unsafe_path");
    for (const part of pathsToParents(path)) {
      const parent = join(this.root, part);
      const info = await stat(parent);
      if (!info) {
        if (!create) return;
        await mkdir(native(parent));
        await syncDir(dirname(parent));
      } else if (info.isSymbolicLink() || !info.isDirectory()) {
        if (!create && !info.isSymbolicLink()) return;
        throw new Error("unsafe_parent");
      }
    }
    const parent = dirname(join(this.root, path));
    if (keyForRoot(await canonical(parent)) !== keyForRoot(parent))
      throw new Error("unsafe_parent");
    return parent;
  }
  private async replace(local: string, item: Item, id: string, expected?: Item) {
    const data = await this.blob(item);
    if (!(await this.parents(item.path, false))) throw new Error("unsafe_parent");
    const temp = join(dirname(local), `.olivercode-${id}`);
    try {
      if (item.mode === "120000") {
        await symlink(data, native(temp));
      } else {
        const f = await open(native(temp), "wx", 0o600);
        try {
          await f.writeFile(data);
          if (host.posixMode)
            await f.chmod(item.permissions ?? (item.mode === "100755" ? 0o755 : 0o644));
          await f.sync();
        } finally {
          await f.close();
        }
      }
      await retry(async () => {
        if (!(await this.parents(item.path, false))) throw new Error("unsafe_parent");
        if (!same((await inspect(local, item.path, this.max))?.item, expected))
          throw new Error("changed_during_restore");
        if (!(await this.parents(item.path, false))) throw new Error("unsafe_parent");
        await rename(native(temp), native(local));
      });
    } finally {
      if ((await this.parents(item.path, false)) && (await stat(temp))) await unlink(native(temp));
    }
  }
}
function pathsToParents(path: string) {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}
