import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  AppSettings,
  type Command,
  type CopyInfo,
  type Project,
  type Query,
  type Receipt,
  type Response,
  type Task,
  type Workspace,
} from "@olivercode/contracts";
import {
  advanceCopy,
  type CopyLocation,
  canonical,
  copyBytes,
  copyChanges,
  copyDirectory,
  copyGitChanged,
  copyOptions,
  disposeCopy,
  type Journal,
  materialize,
  putBackPreview,
  relocateCopy,
  type Snapshot,
  Snapshots,
  verifyCopy,
} from "@olivercode/snapshots";
import type { Ledger } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";
import type { Store } from "./store.ts";

type Settings = AppSettings["copies"];
type Copy = Extract<Workspace, { kind: "copy" }>;
type CopyCommand = Extract<Command, { type: "put_back" | "undo_put_back" | "remove_copy" }>;
type CopyQuery = Extract<Query, { type: "copies" | "copy_options" | "put_back_preview" }>;
type Direction = "finish" | "rollback";

export interface CopyRecord extends CopyLocation {
  taskId: string;
  workspace: Copy;
  baseline?: string;
  include?: string[];
  lastUsedAt: number;
  recoveryPending?: boolean;
  stack: Journal[];
  applied?: { id: string; previous?: Journal; previousAt?: number };
}
interface Runtime {
  data: string;
  git: string;
  max: () => number;
  snapshots: (root: string) => Promise<Snapshots>;
  changing: Set<string>;
  settings?: Settings;
}
const sameRoot = (a: string, b: string) => pathKey(a) === pathKey(b);
const busy = (t: Task) => t.state === "queued" || active(t.state);

export function cancelQueuedCopy(db: Store, task: Task) {
  if (
    task.state !== "queued" ||
    task.workspace?.kind !== "copy" ||
    task.workspace.state !== "preparing"
  )
    return;
  const key = pathKey(task.workDir);
  const row = db.get("copies", key);
  if (row && !row.containerId && row.taskId === task.taskId) {
    row.workspace.state = "removed";
    task.workspace = row.workspace;
    db.put("copies", key, row, row.taskId);
  }
}
export function copyProject(db: Store, root: string): Project | undefined {
  const row = db.get("copies", pathKey(root));
  if (!row) return;
  const project = db.get("projects", pathKey(row.projectDir));
  return {
    projectDir: row.workDir,
    trusted: !!project?.trusted && row.workspace.state === "ready",
    recoveryPending: !!row.recoveryPending,
    missing: row.workspace.state !== "ready",
    pinned: false,
    actions: [],
  };
}
export function saveCopyProject(db: Store, project: Project) {
  const key = pathKey(project.projectDir);
  const row = db.get("copies", key);
  if (!row) return false;
  row.recoveryPending = project.recoveryPending;
  db.put("copies", key, row, row.taskId);
  const original = db.get("projects", pathKey(row.projectDir));
  if (original) db.publish({ type: "project", ...projectStatus(db, original) });
  return true;
}
export function projectStatus(db: Store, project: Project) {
  return {
    ...project,
    recoveryPending:
      project.recoveryPending ||
      db.all("copies").some((c) => c.recoveryPending && sameRoot(c.projectDir, project.projectDir)),
  };
}
export function folderMissing(task: Task, missing: boolean) {
  return missing || (task.workspace?.kind === "copy" && task.workspace.state === "missing");
}
function errorCode(error: unknown) {
  const reason = (error as Error).message;
  if ((error as NodeJS.ErrnoException).code === "ENOSPC") return "no_space";
  return [
    "too_large",
    "no_space",
    "unsupported",
    "invalid_base",
    "invalid_copy",
    "invalid_selection",
    "source_changed",
    "unsafe_parent",
    "unsaved_copy",
    "copy_removed",
    "folder_missing",
    "recovery_pending",
    "project_busy",
    "task_busy",
    "untrusted_project",
    "no_put_back",
    "not_a_copy",
  ].includes(reason)
    ? reason
    : "copy_failed";
}

export class CopyError extends Error {}
export class Copies {
  private readonly ledger: Ledger;
  private readonly db: Store;
  private readonly runtime: Runtime;
  private settings: Settings;
  private readonly creating = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();
  constructor(ledger: Ledger, runtime: Runtime) {
    this.ledger = ledger;
    this.db = ledger.db;
    this.runtime = runtime;
    this.settings = AppSettings.shape.copies.parse(runtime.settings);
  }
  configure(settings?: Settings) {
    if (settings) this.settings = AppSettings.shape.copies.parse(settings);
  }
  close() {
    this.shutdown.abort();
  }
  private get dir() {
    return this.settings.dir ?? join(this.runtime.data, "copies");
  }
  record(root: string) {
    return this.db.get("copies", pathKey(root));
  }
  private owned(taskId: string) {
    const task = this.db.get("tasks", taskId);
    const row = task ? this.record(task.workDir) : this.db.all("copies", taskId)[0];
    if (!row || task?.sideOf) throw new Error("not_a_copy");
    return row;
  }
  private tasks(row: CopyRecord) {
    return this.db.all("tasks").filter((t) => sameRoot(t.workDir, row.workDir));
  }
  private write(row: CopyRecord) {
    this.db.put("copies", pathKey(row.workDir), row, row.taskId);
  }
  private publish(row: CopyRecord) {
    this.write(row);
    for (const task of this.tasks(row)) {
      task.workspace = row.workspace;
      task.folderMissing = folderMissing(task, this.ledger.project(row.projectDir).missing);
      if (row.workspace.state === "removed") {
        task.autoResume = false;
        task.sessionId = undefined;
        this.ledger.pause(task.taskId);
      }
      this.ledger.saveTask(task, task.updatedAt);
    }
  }
  protectProject(root: string) {
    if (this.db.all("copies").some((r) => overlaps(dirname(r.workDir), root)))
      throw new Error("overlapping_data");
  }
  private destination(projectDir: string, token: string) {
    const { root } = copyDirectory(this.dir, projectDir);
    const parent = join(root, token.slice(0, 12));
    if (
      this.db.all("projects").some((p) => overlaps(p.projectDir, parent)) ||
      this.db.all("copies").some((c) => overlaps(dirname(c.workDir), parent)) ||
      (this.settings.dir && overlaps(this.runtime.data, parent))
    )
      throw new Error("overlapping_data");
    return join(parent, "w");
  }
  assign(task: Task, copy?: { base?: string }) {
    if (this.db.all("copies", task.taskId).length) throw new Error("duplicate_task");
    this.protectProject(task.projectDir);
    task.workDir = task.projectDir;
    task.workspace = { kind: "folder" };
    if (!copy) return;
    const token = randomUUID();
    const workDir = this.destination(task.projectDir, token);
    const workspace: Copy = {
      kind: "copy",
      state: "preparing",
      method: "files",
      base: copy.base,
      leftOut: [],
      canUndoPutBack: false,
    };
    task.workDir = workDir;
    task.workspace = workspace;
    this.write({
      taskId: task.taskId,
      workDir,
      projectDir: task.projectDir,
      token,
      workspace,
      stack: [],
      lastUsedAt: Date.now(),
    });
  }
  // A task that carries on another one's work needs the files that work is about.
  share(task: Task, source: Task) {
    this.checkTask(source);
    task.workspace = source.workspace;
    task.workDir = source.workDir;
  }
  start(task: Task, command: Command, old?: Task) {
    if (command.type === "create") this.assign(task, command.copy);
    else if (old && old.taskId !== task.taskId) this.share(task, old);
    else this.checkTask(task);
    const row = this.record(task.workDir);
    if (row) {
      row.lastUsedAt = Date.now();
      this.write(row);
    }
    if (this.blocked(task.workDir)) throw new Error("recovery_pending");
  }
  checkTask(task: Task) {
    if (task.workspace?.kind !== "copy") return;
    const row = this.record(task.workDir);
    if (!row || row.workspace.state === "removed" || row.removing) throw new Error("copy_removed");
    if (row.workspace.state === "preparing") throw new Error("task_busy");
    if (!sameRoot(row.projectDir, task.projectDir)) throw new Error("invalid_copy");
    if (row.recoveryPending) throw new Error("recovery_pending");
  }
  blocked(root: string) {
    return this.db.all("copies").some((c) => c.recoveryPending && overlaps(c.workDir, root));
  }
  private async original(row: CopyRecord) {
    if (!this.ledger.project(row.projectDir).trusted) throw new Error("untrusted_project");
    const real = await canonical(row.projectDir).catch(() => undefined);
    const valid = !!real && sameRoot(real, row.projectDir);
    this.ledger.folder(row.projectDir, !valid);
    if (!valid) throw new Error("folder_missing");
  }
  async check(row: CopyRecord) {
    if (row.removing || row.workspace.state === "removed" || row.workspace.state === "preparing")
      return;
    await this.original(row);
    const valid = await verifyCopy(row, this.runtime.git).then(
      () => true,
      () => false,
    );
    const state = valid ? "ready" : "missing";
    const current = this.record(row.workDir);
    if (!current || current.removing || current.workspace.state === "removed") return;
    if (current.workspace.state !== state) {
      current.workspace.state = state;
      this.db.transaction(() => this.publish(current));
    }
    if (valid && this.ledger.project(current.projectDir).trusted) return current.workDir;
  }
  async owner(root: string) {
    const row = this.record(root);
    if (!row || !(await this.check(row).catch(() => undefined))) return;
    return row.projectDir;
  }
  async project(project: Project) {
    const row = this.record(project.projectDir);
    if (!row) return projectStatus(this.db, project);
    return { ...project, trusted: !!(await this.owner(row.workDir)) };
  }
  roots() {
    return [
      ...this.db.all("projects"),
      ...this.db.all("copies").map((r) => this.ledger.project(r.workDir)),
    ];
  }
  recoveryRoot(root: string) {
    if (this.ledger.project(root).recoveryPending) return root;
    const matches = this.db
      .all("copies")
      .filter((r) => r.recoveryPending && sameRoot(r.projectDir, root));
    if (matches.length > 1) throw new Error("multiple_recoveries");
    return matches[0]?.workDir ?? root;
  }
  async startup() {
    for (const row of this.db.all("copies")) {
      try {
        if (!this.ledger.project(row.projectDir).trusted) continue;
        if (row.workspace.state === "preparing" || row.removing) await this.discard(row);
        else await this.check(row);
      } catch {
        // Unavailable media and uncertain ownership must survive a restart.
      }
    }
  }
  private async serialized<T>(root: string, fn: () => Promise<T>) {
    const key = pathKey(root);
    const previous = this.creating.get(key);
    const next = Promise.resolve(previous).then(fn);
    const settled = next.then(
      () => {},
      () => {},
    );
    this.creating.set(key, settled);
    try {
      return await next;
    } finally {
      if (this.creating.get(key) === settled) this.creating.delete(key);
    }
  }
  async prepare(taskId: string, signal?: AbortSignal): Promise<Task> {
    const task = this.ledger.task(taskId);
    if (task.workspace?.kind !== "copy" || task.workspace.state !== "preparing") return task;
    const row = this.owned(taskId);
    const cancel = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
    try {
      const checkpoint = () => this.db.transaction(() => this.write(row));
      const plan = await this.serialized(row.projectDir, async () => {
        cancel.throwIfAborted();
        await this.original(row);
        return materialize(
          row,
          this.runtime.git,
          this.runtime.max(),
          row.workspace.base,
          cancel,
          checkpoint,
          this.ledger.progress(taskId, task.turnId),
        );
      });
      row.include = plan.include;
      checkpoint();
      const store = await this.runtime.snapshots(row.workDir);
      const baseline = await store.take({ signal: cancel });
      if (baseline.skipped.some((s) => s.path !== ".git" || !row.tree))
        throw new Error("unsupported");
      await this.original(row);
      await verifyCopy(row, this.runtime.git);
      cancel.throwIfAborted();
      row.baseline = baseline.id;
      row.workspace = {
        ...row.workspace,
        state: "ready",
        method: row.tree ? "worktree" : "files",
        branch: row.tree?.branch,
        base: plan.base,
        leftOut: plan.leftOut,
      };
      this.db.transaction(() => this.publish(row));
      return this.ledger.task(taskId);
    } catch (error) {
      await this.serialized(row.projectDir, () => this.discard(row)).catch(() => {});
      throw new CopyError(errorCode(error));
    }
  }
  async ready(row: CopyRecord) {
    if (!(await this.check(row)))
      throw new Error(row.workspace.state === "removed" ? "copy_removed" : "invalid_copy");
  }
  private releaseSnapshots(root: string, ids: string[]) {
    if (!ids.length) return;
    const key = pathKey(root);
    const released = new Set(this.db.get("snapshotReleases", key));
    for (const id of ids) released.add(id);
    this.db.put("snapshotReleases", key, [...released]);
  }
  private async discard(row: CopyRecord) {
    if (row.containerId)
      await disposeCopy(row, this.runtime.git, () => this.db.transaction(() => this.write(row)));
    row.approved = undefined;
    row.removing = false;
    row.workspace.state = "removed";
    this.db.transaction(() => {
      if (row.baseline) this.releaseSnapshots(row.workDir, [row.baseline]);
      this.publish(row);
    });
  }
  async history(task: Task, scheduler: Scheduler, live = false) {
    if (!live && task.workspace?.kind === "copy" && task.workspace.state !== "ready") {
      await scheduler.trusted(task.projectDir);
      return Snapshots.archived({
        root: task.workDir,
        dataDir: join(this.runtime.data, "snapshots"),
        gitPath: this.runtime.git,
      });
    }
    return this.runtime.snapshots(await scheduler.trusted(task.workDir));
  }
  private async expected(row: CopyRecord, work: Snapshots, original: Snapshots) {
    if (!row.baseline) throw new Error("copy_removed");
    const baseline = await work.get(row.baseline);
    return advanceCopy(
      baseline,
      await Promise.all(
        row.stack.map(async (j) => ({ paths: j.paths, target: await original.get(j.target) })),
      ),
    );
  }
  private included(row: CopyRecord, expected: Snapshot) {
    return new Set([...(row.include ?? []), ...expected.files.map((f) => f.path)]);
  }
  private async unsaved(row: CopyRecord, forRemoval = false) {
    if (row.workspace.state !== "ready" || row.removing || row.recoveryPending) return true;
    await this.ready(row);
    if (await copyGitChanged(row, this.runtime.git)) return true;
    const work = await this.runtime.snapshots(row.workDir);
    const original = await this.runtime.snapshots(row.projectDir);
    const expected = await this.expected(row, work, original);
    const include = this.included(row, expected);
    const target = await work.view({ include, localLinksOnly: true });
    const dirs = new Set(target.directories);
    if (target.skipped.some((s) => s.path !== ".git" || !row.tree)) return true;
    // An ignored file or a new empty folder can be the user's only copy.
    for (const item of [...target.files, ...expected.files]) {
      const parts = item.path.split("/");
      for (let i = 1; i < parts.length; i++) dirs.delete(parts.slice(0, i).join("/"));
    }
    for (const dir of expected.initial.directories ?? []) dirs.delete(dir);
    if (dirs.size) return true;
    if (forRemoval) row.approved = target.files.map((item) => [item.path, item.stamp ?? ""]);
    if (!copyChanges(expected, target).changes.length) return false;
    const view = await original.view({ include });
    return putBackPreview(expected, target, view).files.some((file) => !file.same);
  }
  changed(task: Task) {
    if (task.workspace?.kind !== "copy" || !task.workspace.putBackAt) return;
    const row = this.record(task.workDir);
    if (!row) return;
    row.workspace.putBackAt = undefined;
    task.workspace = row.workspace;
    this.publish(row);
  }
  private async list(): Promise<CopyInfo[]> {
    const result: CopyInfo[] = [];
    for (const row of this.db.all("copies")) {
      if (row.workspace.state === "removed") continue;
      const { taskId, projectDir, workDir, lastUsedAt } = row;
      const info: CopyInfo = {
        taskId,
        projectDir,
        workDir,
        method: row.workspace.method,
        lastUsedAt,
        unsaved: true,
      };
      try {
        await this.ready(row);
        info.bytes = await copyBytes(workDir);
        info.unsaved = await this.unsaved(row);
        if (info.unsaved && row.workspace.putBackAt) {
          const current = this.record(workDir);
          if (
            current?.workspace.putBackAt === row.workspace.putBackAt &&
            !this.runtime.changing.has(taskId)
          ) {
            current.workspace.putBackAt = undefined;
            this.db.transaction(() => this.publish(current));
          }
        }
      } catch {
        // Inconclusive counts never make a copy eligible for cleanup.
      }
      result.push(info);
    }
    return result;
  }
  async query(q: CopyQuery, scheduler: Scheduler): Promise<Response> {
    if (q.type === "copies") return { type: q.type, copies: await this.list() };
    if (q.type === "copy_options") {
      const root = await scheduler.trusted(await canonical(q.projectDir));
      this.protectProject(root);
      return this.serialized(root, async () => {
        const result = await copyOptions(root, this.dir, this.runtime.git, this.runtime.max());
        if (result.available) {
          try {
            this.destination(root, randomUUID());
          } catch {
            return { ...result, available: false, reason: "unsupported" as const };
          }
        }
        return result;
      });
    }
    const row = this.owned(q.taskId);
    await this.ready(row);
    const original = await this.runtime.snapshots(row.projectDir);
    const work = await this.runtime.snapshots(row.workDir);
    const expected = await this.expected(row, work, original);
    const include = this.included(row, expected);
    const target = await work.view({ include, localLinksOnly: true });
    return {
      type: q.type,
      ...putBackPreview(expected, target, await original.view({ include })),
    };
  }
  recordRestore(
    command: Extract<Command, { type: "put_back" | "undo_put_back" }>,
    journal: Journal,
    direction: Direction,
  ) {
    const row = this.owned(command.taskId);
    this.db.transaction(() => {
      if (direction === "finish" && row.applied?.id !== journal.id) {
        const previous = command.type === "undo_put_back" ? row.stack.pop() : undefined;
        row.applied = { id: journal.id, previous, previousAt: row.workspace.putBackAt };
        if (command.type === "put_back" && journal.paths.length) row.stack.push(journal);
        row.workspace.putBackAt =
          command.type === "put_back" && journal.completeCopy ? Date.now() : undefined;
      } else if (direction === "rollback" && row.applied?.id === journal.id) {
        if (command.type === "put_back" && journal.paths.length) row.stack.pop();
        if (row.applied.previous) row.stack.push(row.applied.previous);
        row.workspace.putBackAt = row.applied.previousAt;
        row.applied = undefined;
      }
      row.lastUsedAt = Date.now();
      row.workspace.canUndoPutBack = row.stack.length > 0;
      this.publish(row);
      this.ledger.receipt(command, direction === "finish" ? "done" : "interrupted");
    });
  }
  private async transfer(
    row: CopyRecord,
    command: Exclude<CopyCommand, { type: "remove_copy" }>,
    scheduler: Scheduler,
  ) {
    const { projectDir, workDir } = row;
    await scheduler.trusted(projectDir);
    await scheduler.discardProject(projectDir);
    await scheduler.discardProject(workDir);
    const original = await this.runtime.snapshots(projectDir);
    const task = this.db.get("tasks", command.taskId);
    const options = {
      operation: command.commandId,
      overwrite: command.overwrite,
      progress: task && this.ledger.progress(task.taskId, task.turnId),
      include: new Set(row.include),
      onApplied: (journal: Journal, direction: Direction) =>
        this.recordRestore(command, journal, direction),
    };
    const put = async () => {
      await this.ready(row);
      const work = await this.runtime.snapshots(workDir);
      const expected = await this.expected(row, work, original);
      options.include = this.included(row, expected);
      const target = await work.take({ include: options.include, localLinksOnly: true });
      if (
        target.skipped.some((s) => s.reason !== "ignored") &&
        command.type === "put_back" &&
        !command.paths
      )
        throw new Error("unsupported");
      await this.ready(row);
      return original.putBack(work, expected, target, {
        ...options,
        selection: command.type === "put_back" ? command.paths : undefined,
      });
    };
    const undo = async () => {
      const last = row.stack.at(-1);
      if (!last) throw new Error("no_put_back");
      for (const path of last.paths) options.include.add(path);
      return original.restore(last.backup, last.target, {
        ...options,
        paths: last.paths,
        seedDirs: last.createdDirs,
      });
    };
    this.db.transaction(() =>
      this.ledger.saveProject({ ...this.ledger.project(projectDir), recoveryPending: true }),
    );
    try {
      const result = await (command.type === "put_back" ? put() : undo());
      if (result.status === "conflict")
        return this.db.transaction(() =>
          this.ledger.receipt(command, "conflict", { conflicts: result.conflicts }),
        );
      const receipt = this.db.get("commands", command.commandId)?.receipt;
      if (!receipt) throw new Error("invalid_recovery");
      return receipt;
    } finally {
      const pending = !!(await original.pending());
      this.db.transaction(() =>
        this.ledger.saveProject({ ...this.ledger.project(projectDir), recoveryPending: pending }),
      );
    }
  }
  private async remove(row: CopyRecord, scheduler: Scheduler, force = false) {
    if (row.workspace.state === "removed") return;
    if (row.removing) {
      await this.original(row);
      return this.serialized(row.projectDir, () => this.discard(row));
    }
    await scheduler.discardProject(row.workDir);
    await this.ready(row);
    await this.serialized(row.projectDir, async () => {
      if (!force && (await this.unsaved(row, true))) throw new Error("unsaved_copy");
      await this.ready(row);
      await this.discard(row);
    });
  }
  private assertIdle(row: CopyRecord, original: boolean) {
    if (this.ledger.project(row.projectDir).recoveryPending || row.recoveryPending)
      throw new Error("recovery_pending");
    if (
      this.db
        .all("tasks")
        .some(
          (t) =>
            (busy(t) || this.runtime.changing.has(t.taskId)) &&
            (overlaps(t.workDir, row.workDir) || (original && overlaps(t.workDir, row.projectDir))),
        )
    )
      throw new Error("project_busy");
  }
  async command(command: CopyCommand, scheduler: Scheduler): Promise<Receipt> {
    let unlock: (() => void) | undefined;
    const ids: string[] = [];
    try {
      const row = this.owned(command.taskId);
      const original = command.type !== "remove_copy";
      this.assertIdle(row, original);
      unlock = scheduler.reserve(row.workDir, false, original ? row.projectDir : undefined);
      ids.push(...this.tasks(row).map((t) => t.taskId));
      for (const id of ids) this.runtime.changing.add(id);
      this.db.transaction(() => this.ledger.receipt(command, "accepted"));
      if (command.type === "remove_copy") {
        await this.remove(row, scheduler, command.force);
        return this.db.transaction(() => this.ledger.receipt(command, "done"));
      }
      return await this.serialized(row.projectDir, () => this.transfer(row, command, scheduler));
    } catch (error) {
      return this.db.transaction(() =>
        this.ledger.receipt(command, "failed", { error: errorCode(error) }),
      );
    } finally {
      for (const id of ids) this.runtime.changing.delete(id);
      unlock?.();
    }
  }
  async cleanup(scheduler: Scheduler) {
    const days = this.settings.removeAfterDays;
    for (const item of this.db.all("copies")) {
      let unlock: (() => void) | undefined;
      const ids: string[] = [];
      try {
        const row = this.record(item.workDir);
        if (
          !row ||
          !this.ledger.project(row.projectDir).trusted ||
          row.workspace.state === "removed"
        )
          continue;
        this.assertIdle(row, false);
        const tasks = this.tasks(row);
        if (
          !row.removing &&
          !(this.settings.removeWithTask && !tasks.length) &&
          (!days || Date.now() - row.lastUsedAt < days * 86400000)
        )
          continue;
        unlock = scheduler.reserve(row.workDir);
        ids.push(...tasks.map((t) => t.taskId));
        for (const id of ids) this.runtime.changing.add(id);
        await this.remove(row, scheduler);
      } catch {
        // A user edit, an interrupted restore or an unavailable volume wins.
      } finally {
        for (const id of ids) this.runtime.changing.delete(id);
        unlock?.();
      }
    }
  }
  deleting(task: Task) {
    const row = this.record(task.workDir);
    if (row && (row.recoveryPending || this.ledger.project(row.projectDir).recoveryPending))
      throw new Error("recovery_pending");
  }
  async deleted(task: Task, scheduler: Scheduler) {
    const row = this.record(task.workDir);
    if (!row || this.tasks(row).length || !this.settings.removeWithTask) return;
    await this.remove(row, scheduler).catch(() => {});
  }
  references(root: string, keep: Set<string>) {
    for (const row of this.db.all("copies")) {
      if (sameRoot(row.workDir, root) && row.baseline && row.workspace.state !== "removed")
        keep.add(row.baseline);
      if (!sameRoot(row.projectDir, root)) continue;
      for (const j of row.stack) {
        keep.add(j.backup);
        keep.add(j.target);
      }
      if (row.applied?.previous && this.ledger.project(root).recoveryPending) {
        keep.add(row.applied.previous.backup);
        keep.add(row.applied.previous.target);
      }
    }
  }
  async cleanStores(scheduler: Scheduler, clean: (root: string) => Promise<void>) {
    for (const row of this.db.all("copies")) {
      if (row.recoveryPending || !this.ledger.project(row.projectDir).trusted) continue;
      let release: (() => void) | undefined;
      try {
        release = scheduler.reserve(row.workDir);
        await clean(row.workDir);
        if (
          row.workspace.state === "removed" &&
          !this.tasks(row).length &&
          !this.ledger.project(row.projectDir).recoveryPending
        ) {
          this.db.transaction(() => {
            this.releaseSnapshots(
              row.projectDir,
              row.stack.flatMap((j) => [j.backup, j.target]),
            );
            this.db.remove("copies", pathKey(row.workDir));
          });
        }
      } catch {
        // A busy copy or offline data store can be retried independently.
      } finally {
        release?.();
      }
    }
  }
  relocation(tasks: Task[], root: string, references: (id: string) => Set<string>) {
    this.protectProject(root);
    const ids = new Set<string>();
    for (const task of tasks) {
      const row = this.record(task.workDir);
      if (!row) {
        for (const id of references(task.taskId)) ids.add(id);
        continue;
      }
      if (
        row.recoveryPending ||
        row.removing ||
        this.tasks(row).some((t) => !tasks.some((other) => other.taskId === t.taskId))
      )
        throw new Error("task_busy");
      for (const j of row.stack) {
        ids.add(j.target);
        ids.add(j.backup);
      }
    }
    return ids;
  }
  async relocateWorktrees(tasks: Task[], root: string) {
    for (const task of tasks) {
      const row = this.record(task.workDir);
      if (row?.tree && row.workspace.state !== "removed")
        await relocateCopy(row, this.runtime.git, root);
    }
  }
  relocate(task: Task, root: string) {
    const row = this.record(task.workDir);
    if (row) {
      if (row.tree && row.workspace.state === "missing") row.workspace.state = "ready";
      task.workspace = row.workspace;
      row.projectDir = root;
      this.write(row);
    } else task.workDir = root;
    task.projectDir = root;
    task.folderMissing = folderMissing(task, false);
  }
  async discardProject(scheduler: Scheduler, root: string) {
    await scheduler.discardProject(root);
    for (const row of this.db.all("copies"))
      if (overlaps(row.projectDir, root)) await scheduler.discardProject(row.workDir);
  }
}
