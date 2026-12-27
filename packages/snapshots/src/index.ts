import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rmdir, symlink, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Change, Changes, FileDiff } from "@olivercode/contracts";
import { z } from "zod";
import { ObjectStore } from "./git.ts";
import {
  atomicJson,
  canonical,
  keyForRoot,
  native,
  prepareDataDir,
  retry,
  stat,
  syncDir,
  validPath,
} from "./platform.ts";
import { blobId, blocked, type Item, inspect, Snapshot, same, scan } from "./scan.ts";

export type { Snapshot };
export { canonical, prepareDataDir };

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

const journalSchema = z.object({
  id: z.uuid(),
  operation: z.string(),
  backup: z.uuid(),
  target: z.uuid(),
  paths: z.array(z.string().refine(validPath)),
});
export type Journal = z.infer<typeof journalSchema>;
export interface SnapshotOptions {
  root: string;
  dataDir: string;
  gitPath: string;
  maxBytes?: number;
  // Called after each durable replacement. Tests use this to simulate power loss.
  afterFile?: (path: string) => void;
}
export interface RestoreOptions {
  operation?: string;
  overwrite?: string[];
  paths?: string[];
  onApplied?: (journal: Journal, direction: "finish" | "rollback") => void;
}
export type RestoreResult =
  { status: "conflict"; conflicts: string[] } | { status: "done"; journal: Journal };

export class Snapshots {
  readonly root: string;
  readonly directory: string;
  private readonly store: ObjectStore;
  private readonly journalPath: string;
  private readonly options: SnapshotOptions;
  private readonly max: number;
  private busy = false;
  private links = true;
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
    const data = await prepareDataDir(options.dataDir, root);
    const key = createHash("sha256").update(keyForRoot(root)).digest("hex");
    const snapshots = new Snapshots(root, join(data, key), options);
    await snapshots.store.init();
    if (process.platform === "win32") {
      const probe = join(snapshots.directory, randomUUID());
      try {
        await symlink("missing", probe);
        await unlink(probe);
      } catch {
        snapshots.links = false;
      }
    }
    return snapshots;
  }
  private async exclusive<T>(fn: () => Promise<T>) {
    if (this.busy) throw new Error("snapshot_busy");
    this.busy = true;
    try {
      if ((await canonical(this.root)) !== this.root) throw new Error("root_changed");
      return await fn();
    } finally {
      this.busy = false;
    }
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
  private async capture() {
    if (await this.pending()) throw new Error("recovery_pending");
    const snapshot: Snapshot = { id: randomUUID(), files: [], skipped: [] };
    await this.store.save(snapshot.id, scan(this.root, this.max, snapshot, this.links));
    await atomicJson(this.manifest(snapshot.id), snapshot);
    return snapshot;
  }
  take() {
    return this.exclusive(() => this.capture());
  }
  async changes(before: string, after: string) {
    return compare(await this.get(before), await this.get(after));
  }
  private async blob(item: Item) {
    const data = await this.store.blob(item.oid);
    if (blobId(data) !== item.oid) throw new Error("invalid_blob");
    return data;
  }
  async diff(before: string, after: string, path: string): Promise<FileDiff> {
    const left = await this.get(before),
      right = await this.get(after);
    const change = compare(left, right).changes.find((c) => c.path === path);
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
      const changes = compare(target, expected).changes;
      const selection = options.paths ? new Set(options.paths) : undefined;
      const paths = changes
        .flatMap((c) => (c.oldPath ? [c.oldPath, c.path] : [c.path]))
        .filter((p) => !selection || selection.has(p));
      const backup = await this.capture();
      const current = index(backup),
        baseline = index(expected);
      const allowed = new Set(options.overwrite);
      const touched = new Set(paths);
      const indexTarget = index(target);
      const conflicts = paths.filter(
        (path) =>
          blocked(backup.skipped, path) ||
          (!same(baseline.get(path), current.get(path)) && !allowed.has(path)) ||
          pathsToParents(path).some((p) => current.has(p) && !touched.has(p)),
      );
      const preservedDirs = new Set<string>();
      for (const item of [...backup.files, ...backup.skipped]) {
        if (!touched.has(item.path))
          for (const parent of pathsToParents(item.path)) preservedDirs.add(parent);
      }
      for (const path of paths) {
        if (indexTarget.has(path) && preservedDirs.has(path) && !conflicts.includes(path))
          conflicts.push(path);
      }
      if (conflicts.length) return { status: "conflict", conflicts };
      const journal: Journal = {
        id: randomUUID(),
        operation: options.operation ?? "",
        backup: backup.id,
        target: targetId,
        paths,
      };
      await atomicJson(this.journalPath, journal);
      await this.apply(journal, "finish", options.onApplied);
      return { status: "done", journal };
    });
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
    for (const path of order) {
      const to = desired.get(path);
      const parent = await this.parents(path, !!to);
      if (!parent) continue;
      const local = join(this.root, path);
      const stale = join(parent, `.olivercode-${journal.id}`);
      if (await stat(stale)) await unlink(native(stale));
      const info = await stat(local);
      if (info?.isDirectory() && !info.isSymbolicLink()) {
        if (!to) continue;
        await retry(() => rmdir(native(local))); // Never remove a non-empty directory.
      }
      const from = source.get(path);
      const current = (await inspect(local, path, this.max))?.item;
      if (same(current, to)) continue;
      if (!same(current, from)) throw new Error("changed_during_restore");
      if (!to) await retry(() => unlink(native(local)));
      else await this.replace(local, to, journal.id, current);
      await syncDir(parent);
      this.options.afterFile?.(path);
    }
    onApplied?.(journal, direction);
    await unlink(this.journalPath);
    await syncDir(this.directory);
  }
  private async parents(path: string, create: boolean) {
    if (!validPath(path) || (await canonical(this.root)) !== this.root)
      throw new Error("unsafe_path");
    for (const part of pathsToParents(path)) {
      const parent = join(this.root, part);
      const info = await stat(parent);
      if (!info) {
        if (!create) return;
        await mkdir(native(parent));
        await syncDir(dirname(parent));
      } else if (info.isSymbolicLink() || !info.isDirectory()) {
        if (!create) return;
        throw new Error("unsafe_parent");
      }
    }
    return dirname(join(this.root, path));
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
          if (process.platform !== "win32")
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
