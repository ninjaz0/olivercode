import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  AppSettings,
  type Command,
  type CopyInfo,
  type CopyRestore,
  effectiveSettings,
  type Project,
  type PutBackRecord,
  type Query,
  type Receipt,
  type RepositorySet,
  type Response,
  type SnapshotProgress,
  type Task,
  type Workspace,
} from "@olivercode/contracts";
import {
  advanceCopy,
  approveIncomplete,
  type CopyLocation,
  canonical,
  copyBytes,
  copyCache,
  copyChanges,
  copyDirectory,
  copyGitChanged,
  copyOptions,
  discoverRepositories,
  disposeCopy,
  type Journal,
  layoutFor,
  locateCopy,
  type Member,
  materialize,
  materializeMember,
  memberOf,
  putBackPreview,
  readAdvice,
  reconnectCopy,
  recoverAttachment,
  relocateCopy,
  reusableDraft,
  type Snapshot,
  Snapshots,
  startRebuild,
  verifyCopy,
} from "@olivercode/snapshots";
import { resetSession } from "./context.ts";
import { busyParents } from "./delegates.ts";
import type { Ledger } from "./ledger.ts";
import { overlaps, pathKey } from "./paths.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";
import type { Store } from "./store.ts";

type Settings = Partial<Pick<AppSettings, "copies" | "taskSettings">>;
type Copy = Extract<Workspace, { kind: "copy" }>;
type TransferCommand = Extract<Command, { type: "put_back" | "undo_put_back" }>;
type CopyCommand = Extract<
  Command,
  {
    type:
      | "attach_repo"
      | "put_back"
      | "undo_put_back"
      | "remove_copy"
      | "clean_copy_cache"
      | "restore_copy";
  }
>;
type CopyQuery = Extract<
  Query,
  {
    type:
      | "copies"
      | "project_repos"
      | "copy_options"
      | "put_back_preview"
      | "restore_copy_preview"
      | "project_advice";
  }
>;
type Direction = "finish" | "rollback";

type ReturnJournal = Journal & { record?: PutBackRecord; repository?: string };
function destinationOf(row: CopyRecord, repository?: string) {
  if (!repository) return row.projectDir;
  const member = row.layout?.members.find((m) => m.external && m.path === repository);
  if (!member) throw new Error("invalid_selection");
  return member.root;
}
function scopeSnapshot(row: CopyRecord, s: Snapshot, repository?: string): Snapshot {
  const external = row.layout?.members.filter((m) => m.external).map((m) => `${m.path}/`) ?? [];
  const prefix = repository ? `${repository}/` : "";
  const take = (path: string) =>
    prefix ? path.startsWith(prefix) : !external.some((p) => path.startsWith(p));
  const project = <T extends { path: string }>(items: T[]) =>
    items.filter((f) => take(f.path)).map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
  return {
    ...s,
    files: project(s.files),
    skipped: project(s.skipped.filter((f) => !metadata(row, f.path))),
    directories: s.directories?.filter(take).map((p) => p.slice(prefix.length)),
  };
}
function metadata(row: CopyRecord, path: string) {
  return (
    (!!row.tree && path === ".git") ||
    !!row.layout?.members.some((m) => m.tree && path === `${m.path}/.git`)
  );
}
function expose(row: CopyRecord) {
  row.workspace.repositories = row.layout?.members.map(
    ({ path, root, branches, current, external, base, tree }) => ({
      path,
      root,
      branches,
      current: base ?? current,
      external,
      // Rebuilt from a snapshot: the files are there, the Git checkout is not.
      unavailable: tree ? undefined : true,
    }),
  );
}

type Peer = { taskId: string; turnId: string; updatedAt: number };
type PeerMove = { id: string; turnId: string; before?: number; after: number };

export function trackSettlement(db: Store, task: Task) {
  // set_box clears settledAt even when the user chooses the current box.
  if (task.box !== "settled" || task.settledBy || task.settledAt === undefined)
    task.settledByPutBack = undefined;
  if (task.box === "settled" && task.workspace?.kind === "copy" && task.settledAt === undefined) {
    const old = db.get("tasks", task.taskId);
    task.settledAt = old?.box === "settled" ? (old.settledAt ?? Date.now()) : Date.now();
  }
}

export interface CopyRecord extends CopyLocation {
  selection?: RepositorySet;
  attaching?: Member;
  taskId: string;
  workspace: Copy;
  baseline?: string;
  latest?: { id: string; at: number };
  draft?: boolean;
  draftId?: string;
  invalidated?: boolean;
  unfinished?: string[];
  restoring?: { target: CopyLocation; id: string; stage: "folder" | "files" | "verify" };
  include?: string[];
  lastUsedAt: number;
  recoveryPending?: boolean;
  stack: ReturnJournal[];
  applied?: { id: string; previous?: ReturnJournal; previousAt?: number; moves: PeerMove[] };
}
interface Runtime {
  data: string;
  git: string;
  max: () => number;
  snapshots: (root: string) => Promise<Snapshots>;
  changing: Set<string>;
  settings?: Settings;
  inUse?: (workDir: string) => boolean;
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
    trusted:
      !!project?.trusted &&
      row.workspace.state === "ready" &&
      !row.draft &&
      !row.restoring &&
      !row.attaching &&
      !row.removing,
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
    "shared_copy",
    "protected_copy",
    "invalid_recovery",
  ].includes(reason)
    ? reason
    : "copy_failed";
}

export class CopyError extends Error {}
export class Copies {
  private readonly ledger: Ledger;
  private readonly db: Store;
  private readonly runtime: Runtime;
  private settings: AppSettings;
  private readonly preparing = new Map<
    string,
    { abort: AbortController; pending: Promise<void> }
  >();
  private readonly creating = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();
  constructor(ledger: Ledger, runtime: Runtime) {
    this.ledger = ledger;
    this.db = ledger.db;
    this.runtime = runtime;
    this.settings = AppSettings.parse(runtime.settings);
  }
  configure(settings: Settings) {
    if (settings.copies || "taskSettings" in settings) {
      this.settings = AppSettings.parse({
        copies: settings.copies ?? this.settings.copies,
        taskSettings:
          "taskSettings" in settings ? settings.taskSettings : this.settings.taskSettings,
      });
    }
  }
  private timer?: NodeJS.Timeout;
  private sweeping = false;
  schedule(scheduler: Scheduler, track: <T>(result: Promise<T>) => Promise<T>) {
    let next = Date.now() + 3600000;
    this.timer = setInterval(() => {
      if (this.sweeping || this.shutdown.signal.aborted) return;
      const draftsOnly = Date.now() < next;
      if (!draftsOnly) next = Date.now() + 3600000;
      this.sweeping = true;
      void track(this.cleanup(scheduler, draftsOnly))
        .catch(() => {})
        .finally(() => {
          this.sweeping = false;
        });
    }, 60000).unref();
  }
  close() {
    clearInterval(this.timer);
    this.shutdown.abort();
  }
  private get dir() {
    return this.settings.copies.dir ?? join(this.runtime.data, "copies");
  }
  record(root: string) {
    return this.db.get("copies", pathKey(root));
  }
  remember(task: Task, id: string) {
    const row = this.record(task.workDir);
    if (!row || task.sideOf) return;
    row.latest = { id, at: Date.now() };
    this.write(row);
  }
  async rememberRestore(root: string, store: Snapshots) {
    const row = this.record(root);
    if (!row || row.removing || row.restoring || row.workspace.state !== "ready") return;
    try {
      await verifyCopy(row, this.runtime.git);
      const snapshot = await store.take({ localLinksOnly: true, include: new Set(row.include) });
      const current = this.record(root);
      if (current?.token !== row.token) return;
      current.latest = { id: snapshot.id, at: Date.now() };
      this.db.transaction(() => this.write(current));
    } catch {
      // A completed undo stays completed even if the new backup cannot be
      // written. Recovery will show the timestamp of the earlier backup.
    }
  }
  private owned(taskId: string) {
    const task = this.db.get("tasks", taskId);
    const row = task ? this.record(task.workDir) : this.db.all("copies", taskId)[0];
    if (!row || task?.sideOf || task?.delegate?.copy === false) throw new Error("not_a_copy");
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
    if (
      this.db
        .all("copies")
        .some(
          (r) =>
            overlaps(dirname(r.workDir), root) ||
            (r.restoring && overlaps(dirname(r.restoring.target.workDir), root)) ||
            r.workspace.recoveredRepositories?.some((dir) => overlaps(dir, root)) ||
            r.unfinished?.some((dir) => overlaps(dirname(dir), root)),
        )
    )
      throw new Error("overlapping_data");
  }
  private destination(projectDir: string, token: string) {
    const { root } = copyDirectory(this.dir, projectDir);
    const parent = join(root, token.slice(0, 12));
    if (
      this.db.all("projects").some((p) => overlaps(p.projectDir, parent)) ||
      this.db.all("copies").some((c) => overlaps(dirname(c.workDir), parent)) ||
      (this.settings.copies.dir && overlaps(this.runtime.data, parent))
    )
      throw new Error("overlapping_data");
    return join(parent, "w");
  }
  assign(
    task: Task,
    copy?: {
      base?: string;
      baseCommit?: string;
      branchStem?: string;
      repositories?: RepositorySet;
    },
  ) {
    if (this.db.all("copies", task.taskId).length) throw new Error("duplicate_task");
    this.protectProject(task.projectDir);
    task.workDir = task.projectDir;
    task.workspace = { kind: "folder" };
    if (!copy) return;
    const row = this.newCopy(task.taskId, task.projectDir, copy.base);
    row.selection = copy.repositories ?? this.ledger.project(task.projectDir).repositories;
    row.baseCommit = copy.baseCommit;
    row.branchStem = copy.branchStem;
    task.workDir = row.workDir;
    task.workspace = row.workspace;
    this.write(row);
  }
  private newCopy(taskId: string, projectDir: string, base?: string): CopyRecord {
    const token = randomUUID();
    const workDir = this.destination(projectDir, token);
    const workspace: Copy = {
      kind: "copy",
      state: "preparing",
      method: "files",
      base,
      leftOut: [],
      canUndoPutBack: false,
    };
    return { taskId, projectDir, workDir, workspace, token, stack: [], lastUsedAt: Date.now() };
  }
  async prepareDraft(c: Extract<Command, { type: "prepare_copy" }>, scheduler: Scheduler) {
    if (!this.settings.copies.prepareWhileTyping) throw new Error("unsupported");
    // Register before the first await. Changing folders can cancel even the trust check.
    const key = c.draftId ?? pathKey(c.projectDir);
    let job = this.preparing.get(key);
    if (!job) {
      const abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, this.shutdown.signal]);
      job = { abort, pending: this.warm(c, scheduler, signal) };
      this.preparing.set(key, job);
    }
    try {
      await job.pending;
      return this.db.transaction(() => this.ledger.receipt(c, "done"));
    } catch (error) {
      return this.db.transaction(() =>
        this.ledger.receipt(c, "failed", { error: errorCode(error) }),
      );
    } finally {
      if (this.preparing.get(key) === job) this.preparing.delete(key);
    }
  }
  private async warm(
    c: Extract<Command, { type: "prepare_copy" }>,
    scheduler: Scheduler,
    signal: AbortSignal,
  ) {
    const root = await scheduler.trusted(await canonical(c.projectDir));
    signal.throwIfAborted();
    this.protectProject(root);
    const drafts = this.db
      .all("copies")
      .filter(
        (r) =>
          r.draft &&
          !r.invalidated &&
          (r.workspace.state === "preparing" || r.workspace.state === "ready"),
      );
    const current = drafts.find((r) => sameRoot(r.projectDir, root));
    if (current && current.draftId === c.draftId) return;
    if (current || drafts.length >= 4) throw new Error("project_busy");
    const row = this.newCopy(`draft-${randomUUID()}`, root);
    row.draft = true;
    row.draftId = c.draftId;
    this.db.transaction(() => {
      this.write(row);
      this.ledger.receipt(c, "accepted");
    });
    await this.build(row, signal, () => {});
  }
  async cancelDraft(c: Extract<Command, { type: "cancel_prepare_copy" }>, scheduler: Scheduler) {
    const job = this.preparing.get(c.draftId);
    job?.abort.abort();
    // Do not wait for the builder while holding the lock it needs to unwind.
    if (job) await job.pending.catch(() => {});
    this.db.transaction(() => {
      for (const row of this.db.all("copies")) {
        if (!row.draft || row.draftId !== c.draftId || row.workspace.state === "removed") continue;
        row.invalidated = true;
        this.write(row);
      }
    });
    await this.cleanup(scheduler, true, c.draftId);
    return this.db.transaction(() => this.ledger.receipt(c, "done"));
  }
  async create(
    command: Extract<Command, { type: "create" }>,
    root: string,
    enqueue: (root: string, prepared?: string) => Receipt,
  ) {
    const requested = command.copy;
    if (requested?.fromTaskId) {
      const task = this.ledger.task(requested.fromTaskId);
      if (
        requested.repositories ||
        requested.branchStem ||
        requested.base ||
        requested.setupPlanId ||
        requested.draftId ||
        command.batchId ||
        task.sideOf ||
        task.workspace.kind !== "copy" ||
        !sameRoot(task.projectDir, root) ||
        this.runtime.changing.has(task.taskId)
      )
        throw new Error("invalid_copy");
      await this.ready(this.owned(task.taskId));
      return enqueue(root);
    }
    if (
      !requested ||
      requested.repositories ||
      this.ledger.project(root).repositories ||
      requested.branchStem ||
      requested.base ||
      !this.settings.copies.prepareWhileTyping
    )
      return enqueue(root);
    // If Send races the first snapshot, let the same build finish first.
    // Wait outside serialized() so the builder can still acquire the project lock.
    await this.preparing
      .get(requested.draftId ?? pathKey(command.projectDir))
      ?.pending.catch(() => {});
    return this.serialized(root, async () => {
      const draft = this.db
        .all("copies")
        .find(
          (r) =>
            r.draft &&
            !r.invalidated &&
            r.draftId === requested.draftId &&
            r.workspace.state === "ready" &&
            sameRoot(r.projectDir, root),
        );
      if (
        draft?.baseline &&
        !draft.removing &&
        !this.runtime.changing.has(draft.taskId) &&
        Date.now() - draft.lastUsedAt < 300000 &&
        sameRoot(dirname(dirname(draft.workDir)), copyDirectory(this.dir, root).root)
      ) {
        const valid = await this.validDraft(draft).catch(() => false);
        if (
          valid &&
          !this.runtime.changing.has(draft.taskId) &&
          !this.record(draft.workDir)?.invalidated
        )
          return enqueue(root, draft.workDir);
      }
      return enqueue(root);
    });
  }
  private async validDraft(row: CopyRecord) {
    if (row.layout) return false;
    if (!row.baseline) return false;
    await this.original(row);
    const work = await this.runtime.snapshots(row.workDir);
    return reusableDraft(row, this.runtime.git, this.runtime.max(), await work.get(row.baseline));
  }
  // A task that carries on another one's work needs the files that work is about.
  share(task: Task, source: Task) {
    if (this.runtime.changing.has(source.taskId) || !sameRoot(source.projectDir, task.projectDir))
      throw new Error("task_busy");
    this.checkTask(source);
    task.workspace = source.workspace;
    task.workDir = source.workDir;
  }
  start(task: Task, command: Command, old?: Task, prepared?: string) {
    if (old && old.taskId !== task.taskId) this.share(task, old);
    else if (command.type === "create" && prepared) {
      const candidate = this.record(prepared);
      if (
        !candidate?.draft ||
        candidate.invalidated ||
        candidate.draftId !== command.copy?.draftId ||
        candidate.removing ||
        candidate.workspace.state !== "ready" ||
        !sameRoot(candidate.projectDir, task.projectDir)
      )
        throw new Error("invalid_copy");
      candidate.taskId = task.taskId;
      candidate.draft = undefined;
      candidate.draftId = undefined;
      task.workspace = candidate.workspace;
      task.workDir = prepared;
      this.write(candidate);
    } else if (command.type === "create" && command.copy?.fromTaskId) {
      const source = this.ledger.task(command.copy.fromTaskId);
      if (
        source.sideOf ||
        source.workspace.kind !== "copy" ||
        source.workspace.state !== "ready" ||
        !sameRoot(source.projectDir, task.projectDir)
      )
        throw new Error("invalid_copy");
      this.share(task, source);
    } else if (command.type === "create") this.assign(task, command.copy);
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
    if (row.workspace.state === "preparing" || row.restoring || row.draft)
      throw new Error("task_busy");
    if (!sameRoot(row.projectDir, task.projectDir)) throw new Error("invalid_copy");
    if (row.recoveryPending || row.attaching) throw new Error("recovery_pending");
  }
  blocked(root: string) {
    return this.db.all("copies").some((c) => c.recoveryPending && overlaps(c.workDir, root));
  }
  private async original(row: CopyRecord) {
    if (!this.ledger.project(row.projectDir).trusted) throw new Error("untrusted_project");
    for (const m of row.layout?.members ?? [])
      if (m.external && !this.ledger.project(m.root).trusted) throw new Error("untrusted_project");
    const real = await canonical(row.projectDir).catch(() => undefined);
    const valid = !!real && sameRoot(real, row.projectDir);
    this.ledger.folder(row.projectDir, !valid);
    if (!valid) throw new Error("folder_missing");
  }
  async check(row: CopyRecord) {
    if (
      row.attaching ||
      row.restoring ||
      row.removing ||
      row.workspace.state === "removed" ||
      row.workspace.state === "preparing"
    )
      return;
    await this.original(row);
    const valid = await verifyCopy(row, this.runtime.git).then(
      () => true,
      () => false,
    );
    const state = valid ? "ready" : "missing";
    const current = this.record(row.workDir);
    if (!current || current.removing || current.workspace.state === "removed" || !current.baseline)
      return;
    if (current.workspace.state !== state) {
      current.workspace.state = state;
      this.db.transaction(() => this.publish(current));
    }
    if (valid && this.ledger.project(current.projectDir).trusted) return current.workDir;
  }
  async owner(root: string) {
    const row = this.record(root);
    if (
      !row ||
      row.draft ||
      this.runtime.changing.has(row.taskId) ||
      !(await this.check(row).catch(() => undefined)) ||
      this.runtime.changing.has(row.taskId)
    )
      return;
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
  private async cancelAttachment(row: CopyRecord) {
    const member = row.attaching;
    if (!member) return;
    await this.original(row);
    if (member.external && !this.ledger.project(member.root).trusted)
      throw new Error("untrusted_project");
    const saved = await recoverAttachment(row, member, this.runtime.git, this.runtime.max(), () =>
      this.db.transaction(() => this.write(row)),
    );
    if (saved) {
      row.workspace.recoveredRepositories = [...(row.workspace.recoveredRepositories ?? []), saved];
    }
    row.attaching = undefined;
    this.db.transaction(() => this.publish(row));
  }
  async startup() {
    for (const row of this.db.all("copies")) {
      try {
        // A renderer's draft ID never survives restarting the app.
        if (row.draftId && row.draft && !row.invalidated) {
          row.invalidated = true;
          this.db.transaction(() => this.write(row));
        }
        if (!this.ledger.project(row.projectDir).trusted) continue;
        await this.serialized(row.projectDir, async () => {
          await this.cancelAttachment(row);
          if (row.workspace.state === "preparing") await this.discard(row);
          else if (!row.removing) await this.check(row);
        });
        // Approved removals resume in cleanup, under the normal reservation
        // and the same usage checks as a new removal.
      } catch {
        // Unavailable media and uncertain ownership must survive a restart.
      }
    }
  }
  async serialized<T>(root: string, fn: () => Promise<T>) {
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
    await this.build(row, cancel, this.ledger.progress(taskId, task.turnId));
    return this.ledger.task(taskId);
  }
  private async build(
    row: CopyRecord,
    cancel: AbortSignal,
    progress: (step: SnapshotProgress) => void,
  ) {
    return this.serialized(row.projectDir, async () => {
      try {
        const checkpoint = () => this.db.transaction(() => this.write(row));
        cancel.throwIfAborted();
        await this.original(row);
        row.layout = await layoutFor(
          row.projectDir,
          this.runtime.git,
          (dir) => this.ledger.project(dir).trusted,
          row.selection,
        );
        if (row.layout && row.draft) throw new Error("unsupported");
        checkpoint();
        const plan = await materialize(
          row,
          this.runtime.git,
          this.runtime.max(),
          row.workspace.base,
          cancel,
          checkpoint,
          progress,
        );
        row.include = plan.include;
        expose(row);
        checkpoint();
        const store = await this.runtime.snapshots(row.workDir);
        const baseline = await store.take({ signal: cancel });
        if (baseline.skipped.some((s) => !metadata(row, s.path))) throw new Error("unsupported");
        await this.original(row);
        await verifyCopy(row, this.runtime.git);
        cancel.throwIfAborted();
        if (
          row.draft &&
          !(await reusableDraft(row, this.runtime.git, this.runtime.max(), baseline))
        )
          throw new Error("source_changed");
        cancel.throwIfAborted();
        row.baseline = baseline.id;
        row.latest = { id: baseline.id, at: Date.now() };
        row.workspace = {
          ...row.workspace,
          state: "ready",
          method: row.tree ? "worktree" : "files",
          branch: row.tree?.branch,
          base: plan.base,
          leftOut: plan.leftOut,
        };
        this.db.transaction(() => this.publish(row));
      } catch (error) {
        await this.discard(row).catch(() => {});
        throw new CopyError(errorCode(error));
      }
    });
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
  private async discard(row: CopyRecord, guard?: () => void) {
    if (!row.baseline && !row.removing && row.directoryId) {
      try {
        await this.original(row);
        await approveIncomplete(row, this.runtime.git, this.runtime.max());
      } catch {
        row.workspace.state = "missing";
        this.db.transaction(() => this.publish(row));
        return;
      }
    }
    if (row.containerId)
      await disposeCopy(
        row,
        this.runtime.git,
        () => this.db.transaction(() => this.write(row)),
        guard,
      );
    row.approved = undefined;
    row.approvedDirs = undefined;
    row.removing = false;
    row.workspace.state = "removed";
    this.db.transaction(() => {
      if (!this.tasks(row).length) this.releaseSnapshots(row.workDir, this.ids(row));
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
  private async expected(
    row: CopyRecord,
    work: Snapshots,
    original: Snapshots,
    repository?: string,
  ) {
    if (!row.baseline) throw new Error("copy_removed");
    const baseline = await work.get(row.baseline);
    return advanceCopy(
      scopeSnapshot(row, baseline, repository),
      await Promise.all(
        row.stack
          .filter((j) => j.repository === repository)
          .map(async (j) => ({ paths: j.paths, target: await original.get(j.target) })),
      ),
    );
  }
  private included(row: CopyRecord, expected: Snapshot) {
    return new Set([...(row.include ?? []), ...expected.files.map((f) => f.path)]);
  }
  private async status(
    row: CopyRecord,
    forRemoval = false,
  ): Promise<NonNullable<CopyInfo["status"]>> {
    if (row.workspace.state !== "ready" || row.removing || row.recoveryPending || row.restoring)
      return "unknown";
    await this.ready(row);
    if (await copyGitChanged(row, this.runtime.git)) return "unsaved";
    const work = await this.runtime.snapshots(row.workDir);
    const original = await this.runtime.snapshots(row.projectDir);
    const expected = await this.expected(row, work, original);
    const include = this.included(row, expected);
    const target = await work.view({ include, localLinksOnly: true });
    const dirs = new Set(target.directories);
    if (target.skipped.some((s) => s.reason !== "ignored")) return "unknown";
    if (target.skipped.some((s) => !metadata(row, s.path))) return "unsaved";
    // An ignored file or a new empty folder can be the user's only copy.
    for (const item of [...target.files, ...expected.files]) {
      const parts = item.path.split("/");
      for (let i = 1; i < parts.length; i++) dirs.delete(parts.slice(0, i).join("/"));
    }
    for (const dir of expected.initial.directories ?? []) dirs.delete(dir);
    if (dirs.size) return "unsaved";
    if (forRemoval) {
      row.approved = target.files.map((item) => [item.path, item.stamp ?? ""]);
      row.approvedDirs = target.directories;
    }
    for (const m of row.layout?.members ?? []) {
      if (!m.external) continue;
      const external = await this.runtime.snapshots(m.root);
      const start = await this.expected(row, work, external, m.path);
      if (
        putBackPreview(start, scopeSnapshot(row, target, m.path), await external.view()).files.some(
          (f) => !f.same,
        )
      )
        return "unsaved";
    }
    const local = scopeSnapshot(row, target);
    if (!copyChanges(expected, local).changes.length)
      return row.stack.length ? "returned" : "unchanged";
    const view = await original.view({ include });
    if (view.skipped.some((s) => s.reason !== "ignored")) return "unknown";
    if (putBackPreview(expected, local, view).files.some((file) => !file.same)) return "unsaved";
    return "returned";
  }
  changed(task: Task) {
    if (task.workspace?.kind !== "copy" || !task.workspace.putBackAt) return;
    const row = this.record(task.workDir);
    if (!row) return;
    row.workspace.putBackAt = undefined;
    task.workspace = row.workspace;
    this.publish(row);
  }
  private policy(row: CopyRecord) {
    const owner = this.tasks(row).find((t) => !t.sideOf)?.taskId ?? row.taskId;
    return effectiveSettings(this.settings, row.projectDir, owner).cleanup;
  }
  private retain(row: CopyRecord, state: CopyInfo["status"]) {
    if (row.draft) return false;
    const policy = this.policy(row);
    return (
      (state === "returned" && policy.keepReturned) ||
      (state === "unchanged" && policy.keepUnchanged)
    );
  }
  private protected(row: CopyRecord, tasks = this.tasks(row)): CopyInfo["keep"] {
    if (row.restoring || row.removing || row.recoveryPending) return "interrupted";
    if (row.workspace.state === "preparing") return "preparing";
    const parents = busyParents(this.db.all("tasks"), this.runtime.changing);
    if (tasks.some((t) => parents.has(t.taskId))) return "busy";
    if (tasks.filter((t) => !t.sideOf).length > 1) return "shared";
    if (
      this.runtime.inUse?.(row.workDir) ||
      tasks.some(
        (t) =>
          busy(t) ||
          t.state === "login_required" ||
          t.planReady ||
          t.goal?.state === "active" ||
          t.recording ||
          t.autoResume ||
          this.ledger.queue(t.taskId).length,
      )
    )
      return "busy";
    if (!this.ledger.project(row.projectDir).trusted || row.workspace.state !== "ready")
      return "offline";
  }
  private ensureUnused(row: CopyRecord) {
    const keep = this.protected(row.removing ? { ...row, removing: false } : row);
    if (keep === "shared") throw new Error("shared_copy");
    if (keep) throw new Error("project_busy");
  }
  private async list(): Promise<CopyInfo[]> {
    const result: CopyInfo[] = [];
    for (const row of this.db.all("copies")) {
      if (row.workspace.state === "removed" || (row.draft && row.workspace.state === "preparing"))
        continue;
      const { taskId, projectDir, workDir, lastUsedAt } = row;
      const info: CopyInfo = {
        taskId,
        projectDir,
        workDir,
        method: row.workspace.method,
        lastUsedAt,
        unsaved: true,
        status: "unknown",
        keep: this.protected(row),
        settledAt: this.tasks(row).find((t) => !t.sideOf && t.box === "settled")?.settledAt,
      };
      try {
        await this.ready(row);
        info.bytes = await copyBytes(workDir);
        info.status = await this.status(row);
        info.unsaved = info.status === "unknown" || info.status === "unsaved";
        info.keep =
          this.protected(row) ?? (this.retain(row, info.status) ? "protected" : undefined);
        if (!info.keep && info.status === "unsaved" && !row.draft)
          info.cache = await copyCache(row, this.runtime.git);
        if (row.draft && !info.unsaved) continue;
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
    if (q.type === "project_advice") {
      const root = await scheduler.trusted(await canonical(q.projectDir));
      this.protectProject(root);
      return { type: q.type, advice: await readAdvice(root) };
    }
    if (q.type === "restore_copy_preview") {
      const row = this.owned(q.taskId);
      return this.serialized(row.projectDir, async () => ({
        type: q.type,
        ...(await this.restorePreview(this.owned(q.taskId))),
      }));
    }
    if (q.type === "project_repos") {
      const root = await scheduler.trusted(await canonical(q.projectDir));
      const found = await discoverRepositories(root, this.runtime.git, q.details);
      return { type: q.type, ...found, selection: this.ledger.project(root).repositories };
    }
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
    const original = await this.runtime.snapshots(destinationOf(row, q.repository));
    const work = await this.runtime.snapshots(row.workDir);
    const expected = await this.expected(row, work, original, q.repository);
    const include = this.included(row, expected);
    const target = await work.view({ include, localLinksOnly: true });
    return {
      type: q.type,
      ...putBackPreview(
        expected,
        scopeSnapshot(row, target, q.repository),
        await original.view({ include: new Set(expected.files.map((f) => f.path)) }),
      ),
    };
  }
  private peers(row: CopyRecord, batchId: string, taskId: string) {
    return this.db
      .all("tasks")
      .filter(
        (t) =>
          !t.sideOf &&
          t.taskId !== taskId &&
          t.batchId === batchId &&
          sameRoot(t.projectDir, row.projectDir),
      );
  }
  private canSettle(task: Task, peer: Peer) {
    return (
      task.box === "active" &&
      task.state === "completed" &&
      !task.planReady &&
      task.goal?.state !== "active" &&
      !task.folderMissing &&
      task.workspace.kind === "copy" &&
      task.workspace.state === "ready" &&
      !task.workspace.putBackAt &&
      task.turnId === peer.turnId &&
      task.updatedAt === peer.updatedAt &&
      !this.runtime.changing.has(task.taskId) &&
      !busyParents(this.db.all("tasks"), this.runtime.changing).has(task.taskId) &&
      !this.ledger.queue(task.taskId).length
    );
  }
  private confirmPick(row: CopyRecord, command: Extract<Command, { type: "put_back" }>) {
    const pick = command.pick;
    if (!pick) return;
    const chosen = this.ledger.task(command.taskId);
    const others = this.peers(row, pick.batchId, command.taskId).filter((t) => t.box === "active");
    const selected = new Map(pick.peers.map((p) => [p.taskId, p]));
    if (
      chosen.batchId !== pick.batchId ||
      chosen.box !== "active" ||
      chosen.state !== "completed" ||
      chosen.planReady ||
      selected.size !== others.length ||
      selected.size !== pick.peers.length ||
      others.some(
        (t) => !selected.has(t.taskId) || !this.canSettle(t, selected.get(t.taskId) as Peer),
      )
    )
      throw new Error("source_changed");
  }
  // Called in exactly the transaction publishing both the receipt and the
  // workspace. A replay can never settle an unrelated or newly active peer.
  private movePeers(row: CopyRecord, record: PutBackRecord, settle: boolean, peers?: Peer[]) {
    const moves: PeerMove[] = [];
    if (!record.batchId) return moves;
    const current = new Map(
      this.peers(row, record.batchId, record.taskId).map((t) => [t.taskId, t]),
    );
    const wanted = settle
      ? (peers ?? [])
      : record.settled.map((taskId) => ({ taskId, turnId: "", updatedAt: 0 }));
    for (const peer of wanted) {
      const t = current.get(peer.taskId);
      if (
        !t ||
        (settle
          ? !this.canSettle(t, peer)
          : t.box !== "settled" ||
            t.settledByPutBack !== record.id ||
            busy(t) ||
            this.runtime.changing.has(t.taskId))
      ) {
        if (settle) record.unchangedPeers.push(peer.taskId);
        continue;
      }
      const now = Date.now();
      moves.push({ id: t.taskId, turnId: t.turnId, before: t.settledAt, after: now });
      if (settle) record.settled.push(t.taskId);
      this.ledger.saveTask(
        {
          ...t,
          box: settle ? "settled" : "active",
          settledByPutBack: settle ? record.id : undefined,
          settledAt: settle ? now : undefined,
        },
        now,
      );
    }
    return moves;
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
        const applied = {
          id: journal.id,
          previous,
          previousAt: row.workspace.putBackAt,
          moves: [] as PeerMove[],
        };
        row.applied = applied;
        if (command.type === "put_back" && journal.paths.length) {
          const batchId = command.pick?.batchId ?? this.db.get("tasks", command.taskId)?.batchId;
          const record: PutBackRecord = {
            id: journal.id,
            taskId: command.taskId,
            batchId,
            peers: batchId
              ? [
                  ...new Set([
                    ...this.peers(row, batchId, command.taskId).map((t) => t.taskId),
                    ...(command.pick?.peers.map((p) => p.taskId) ?? []),
                  ]),
                ]
              : undefined,
            at: Date.now(),
            written: journal.written ?? journal.paths.length,
            partial: !journal.completeCopy,
            settled: [],
            unchangedPeers: [],
          };
          applied.moves = this.movePeers(row, record, true, command.pick?.peers);
          row.stack.push({ ...journal, record, repository: command.repository });
        }
        if (previous?.record) applied.moves = this.movePeers(row, previous.record, false);
        row.workspace.putBackAt =
          command.type === "put_back" &&
          journal.completeCopy &&
          !row.layout?.members.some((m) => m.external)
            ? Date.now()
            : undefined;
      } else if (direction === "rollback" && row.applied?.id === journal.id) {
        const record =
          command.type === "put_back"
            ? journal.paths.length
              ? row.stack.pop()?.record
              : undefined
            : row.applied.previous?.record;
        if (record)
          for (const move of row.applied.moves ?? []) {
            const task = this.db.get("tasks", move.id);
            if (
              !task ||
              task.turnId !== move.turnId ||
              task.updatedAt !== move.after ||
              busy(task) ||
              task.batchId !== record.batchId ||
              !sameRoot(task.projectDir, row.projectDir)
            )
              continue;
            if (
              command.type === "put_back"
                ? task.settledByPutBack !== record.id
                : task.box !== "active"
            )
              continue;
            this.ledger.saveTask({
              ...task,
              box: move.before === undefined ? "active" : "settled",
              settledAt: move.before,
              settledByPutBack: move.before === undefined ? undefined : record.id,
            });
          }
        if (row.applied.previous) row.stack.push(row.applied.previous);
        row.workspace.putBackAt = row.applied.previousAt;
        row.applied = undefined;
      }
      row.workspace.lastPutBack = row.stack.at(-1)?.record;
      row.lastUsedAt = Date.now();
      row.workspace.canUndoPutBack = row.stack.length > 0;
      this.publish(row);
      const putBack =
        command.type === "put_back"
          ? journal.paths.length
            ? row.workspace.lastPutBack
            : undefined
          : row.applied?.previous?.record;
      this.ledger.receipt(
        command,
        direction === "finish" ? "done" : "interrupted",
        direction === "finish" && putBack ? { putBack } : {},
      );
    });
  }
  private async transfer(row: CopyRecord, command: TransferCommand, scheduler: Scheduler) {
    const { workDir } = row;
    const repository =
      command.type === "undo_put_back" ? row.stack.at(-1)?.repository : command.repository;
    const projectDir = destinationOf(row, repository);
    if (command.type === "put_back") this.confirmPick(row, command);
    else if (command.putBackId && command.putBackId !== row.stack.at(-1)?.id)
      throw new Error("source_changed");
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
      const expected = await this.expected(row, work, original, repository);
      options.include = this.included(row, expected);
      const target = await work.take({ include: options.include, localLinksOnly: true });
      if (task) this.db.transaction(() => this.remember(task, target.id));
      if (
        target.skipped.some((s) => s.reason !== "ignored") &&
        command.type === "put_back" &&
        !command.paths
      )
        throw new Error("unsupported");
      await this.ready(row);
      return original.putBack(work, expected, scopeSnapshot(row, target, repository), {
        ...options,
        include: new Set(expected.files.map((f) => f.path)),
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
  private ids(row: CopyRecord) {
    const ids = new Set<string>();
    if (row.baseline) ids.add(row.baseline);
    if (row.latest) ids.add(row.latest.id);
    for (const task of this.tasks(row))
      for (const record of this.db.all("turns", task.taskId)) {
        if (record.turn.before) ids.add(record.turn.before);
        if (record.turn.after) ids.add(record.turn.after);
        for (const journal of record.undoStack ?? []) {
          ids.add(journal.target);
          ids.add(journal.backup);
        }
      }
    return [...ids];
  }
  private async restorePreview(row: CopyRecord): Promise<CopyRestore> {
    await this.original(row);
    const tasks = this.tasks(row);
    if (!tasks.length || row.draft || row.workspace.state === "preparing")
      throw new Error("invalid_copy");
    const found = await locateCopy(row, this.runtime.git, row.workspace.state === "removed");
    const interrupted =
      row.restoring && found.cause !== "found" && found.cause !== "moved"
        ? row.restoring
        : undefined;
    const result: CopyRestore = {
      cause: interrupted ? "interrupted" : found.cause,
      action: "none",
      version: "",
      path: interrupted?.target.workDir ?? found.path,
      tasks: tasks.filter((t) => !t.sideOf).length,
      files: 0,
      skipped: [],
      stage: interrupted?.stage,
    };
    if (!row.removing && !row.recoveryPending) {
      if (result.cause === "moved" || result.cause === "found") result.action = "reconnect";
      else if (["removed", "lost", "interrupted"].includes(result.cause)) {
        try {
          const archive = await Snapshots.archived({
            root: row.workDir,
            dataDir: join(this.runtime.data, "snapshots"),
            gitPath: this.runtime.git,
          });
          const fallback = tasks
            .flatMap((t) => this.db.all("turns", t.taskId).map((r) => r.turn))
            .filter((t) => t.after)
            .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))[0];
          const id = row.restoring?.id ?? row.latest?.id ?? fallback?.after ?? row.baseline;
          if (id && row.baseline) {
            await archive.get(row.baseline);
            const snapshot = await archive.get(id);
            result.snapshot = id;
            result.savedAt = row.latest?.at ?? fallback?.endedAt;
            result.files = snapshot.files.length;
            result.skipped = snapshot.skipped.map((f) => f.path);
            result.action = "snapshot";
          }
        } catch {
          /* An unreadable archive cannot authorize a fresh start. */
        }
      }
    }
    result.version = createHash("sha256")
      .update(
        JSON.stringify([
          row.token,
          row.projectDir,
          this.dir,
          result,
          tasks.map((t) => [t.taskId, t.turnId, t.workDir]),
        ]),
      )
      .digest("hex");
    return result;
  }
  private async restoreCopy(row: CopyRecord, version: string, scheduler: Scheduler, fresh = false) {
    const preview = await this.restorePreview(row);
    if (preview.version !== version || preview.action === "none") throw new Error("source_changed");
    if (this.runtime.inUse?.(row.workDir)) throw new Error("project_busy");
    await scheduler.discardProject(row.workDir);
    if (fresh && !preview.stage) throw new Error("invalid_selection");
    if (row.restoring && (fresh || preview.action === "reconnect")) {
      // Keep an interrupted attempt intact, including any edits made since.
      row.unfinished ??= [];
      row.unfinished.push(row.restoring.target.workDir);
      row.restoring = undefined;
    }
    if (preview.action === "reconnect") {
      await reconnectCopy(row, this.runtime.git, preview.path);
      row.workspace.state = "ready";
      row.lastUsedAt = Date.now();
      this.db.transaction(() => this.publish(row));
      return;
    }
    if (!preview.snapshot) throw new Error("invalid_recovery");
    const token = randomUUID();
    row.restoring ??= {
      target: {
        projectDir: row.projectDir,
        token,
        workDir: this.destination(row.projectDir, token),
      },
      id: preview.snapshot,
      stage: "folder",
    };
    const progress = row.restoring;
    const checkpoint = () => this.db.transaction(() => this.write(row));
    checkpoint();
    const target = progress.target;
    await startRebuild(target, checkpoint);
    if (!target.directoryId) throw new Error("invalid_copy");
    progress.stage = "files";
    checkpoint();
    const store = await Snapshots.open({
      root: target.workDir,
      dataDir: join(this.runtime.data, "snapshots"),
      gitPath: this.runtime.git,
      requireCanonical: true,
      maxBytes: this.runtime.max(),
    });
    const ids = this.ids(row);
    await store.importStored(row.workDir, new Set([...ids, progress.id]));
    await store.rebuildCopy(progress.id, target.directoryId, () =>
      this.shutdown.signal.throwIfAborted(),
    );
    progress.stage = "verify";
    checkpoint();
    await this.original(row);
    await verifyCopy(target, this.runtime.git);
    const next: CopyRecord = {
      ...row,
      token: target.token,
      workDir: target.workDir,
      containerId: target.containerId,
      directoryId: target.directoryId,
      storageId: target.storageId,
      tree: undefined,
      layout: row.layout && {
        ...row.layout,
        members: row.layout.members.map((m) => ({
          ...m,
          tree: undefined,
          directoryId: undefined,
        })),
      },
      restoring: undefined,
      approved: undefined,
      removing: false,
      lastUsedAt: Date.now(),
      workspace: {
        ...row.workspace,
        state: "ready",
        method: "files",
        branch: undefined,
        putBackAt: undefined,
      },
    };
    expose(next);
    this.db.transaction(() => {
      const tasks = this.tasks(row);
      this.db.remove("copies", pathKey(row.workDir));
      this.write(next);
      for (const task of tasks) {
        task.workDir = next.workDir;
        task.workspace = next.workspace;
        task.permission = "ask";
        task.folderMissing = false;
        resetSession(this.ledger, task, "history");
        this.ledger.saveTask(task);
      }
    });
  }
  private async remove(row: CopyRecord, scheduler: Scheduler, force = false, cleanup = false) {
    if (row.workspace.state === "removed") return;
    await this.serialized(row.projectDir, async () => {
      const current = this.record(row.workDir);
      if (!current || current.taskId !== row.taskId || current.workspace.state === "removed")
        return;
      if (row.removing) {
        await this.original(row);
        this.ensureUnused(row);
        return this.discard(row, () => this.ensureUnused(row));
      }
      await scheduler.discardProject(row.workDir);
      await this.ready(row);
      let state: CopyInfo["status"];
      const guard = () => {
        this.ensureUnused(row);
        if (cleanup && this.retain(row, state)) throw new Error("protected_copy");
        if (!this.ledger.project(row.projectDir).trusted) throw new Error("untrusted_project");
      };
      guard();
      state = force ? undefined : await this.status(row, true);
      if (state === "unsaved" || state === "unknown" || (row.draft && state !== "unchanged"))
        throw new Error("unsaved_copy");
      if (cleanup && this.retain(row, state)) throw new Error("protected_copy");
      if (!force && this.tasks(row).length) {
        const work = await this.runtime.snapshots(row.workDir);
        const last = await work.take({
          include: new Set(row.approved?.map(([path]) => path)),
          localLinksOnly: true,
        });
        if (last.skipped.some((s) => !metadata(row, s.path))) throw new Error("unsaved_copy");
        row.latest = { id: last.id, at: Date.now() };
      }
      await this.ready(row);
      guard();
      await this.discard(row, guard);
    });
  }
  private assertIdle(row: CopyRecord, original: boolean) {
    if (this.ledger.project(row.projectDir).recoveryPending || row.recoveryPending)
      throw new Error("recovery_pending");
    const tasks = this.db.all("tasks");
    const parents = busyParents(tasks, this.runtime.changing);
    if (
      tasks.some(
        (t) =>
          (busy(t) || this.runtime.changing.has(t.taskId) || parents.has(t.taskId)) &&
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
      const original =
        command.type === "put_back" ||
        command.type === "undo_put_back" ||
        command.type === "clean_copy_cache";
      this.assertIdle(row, original);
      const destination =
        command.type === "put_back"
          ? destinationOf(row, command.repository)
          : command.type === "undo_put_back"
            ? destinationOf(row, row.stack.at(-1)?.repository)
            : command.type === "attach_repo"
              ? command.projectDir
              : row.projectDir;
      unlock = scheduler.reserve(
        row.workDir,
        false,
        original || command.type === "attach_repo" ? destination : undefined,
      );
      ids.push(...new Set([row.taskId, ...this.tasks(row).map((t) => t.taskId)]));
      for (const id of ids) this.runtime.changing.add(id);
      this.db.transaction(() => this.ledger.receipt(command, "accepted"));
      if (command.type === "attach_repo") {
        return await this.serialized(row.projectDir, async () => {
          await this.cancelAttachment(row);
          await this.ready(row);
          if (!row.baseline) throw new Error("invalid_copy");
          const m = await memberOf(
            row.projectDir,
            command.projectDir,
            this.runtime.git,
            (dir) => this.ledger.project(dir).trusted,
            command.base,
          );
          if (row.layout?.members.some((x) => sameRoot(x.root, m.root)))
            throw new Error("duplicate_repository");
          if (m.external) await scheduler.trusted(m.root);
          const work = await this.runtime.snapshots(row.workDir);
          const checkpoint = () => this.db.transaction(() => this.write(row));
          let next: Snapshot;
          try {
            const additions = await materializeMember(
              row,
              m,
              this.runtime.git,
              this.runtime.max(),
              this.shutdown.signal,
              () => {
                row.attaching = m;
                checkpoint();
              },
              () => {},
            );
            const include = [...(row.include ?? []), ...additions];
            next = await work.take({ include: new Set(include) });
            const baseline = await work.extendBaseline(row.baseline, next, `${m.path}/`);
            row.include = include;
            row.baseline = baseline;
          } catch (error) {
            await this.cancelAttachment(row);
            throw error;
          }
          row.attaching = undefined;
          row.layout ??= { members: [], omit: [], shared: true };
          row.layout.members.push(m);
          expose(row);
          row.latest = { id: next.id, at: Date.now() };
          return this.db.transaction(() => {
            this.publish(row);
            return this.ledger.receipt(command, "done");
          });
        });
      }
      if (command.type === "remove_copy") {
        if (command.cleanup && command.force) throw new Error("invalid_selection");
        await this.remove(row, scheduler, command.force, command.cleanup);
        return this.db.transaction(() => this.ledger.receipt(command, "done"));
      }
      if (command.type === "restore_copy" || command.type === "clean_copy_cache") {
        await this.serialized(row.projectDir, async () => {
          if (command.type === "restore_copy")
            return this.restoreCopy(row, command.version, scheduler, command.fresh);
          await this.ready(row);
          this.ensureUnused(row);
          await copyCache(row, this.runtime.git, {
            version: command.version,
            guard: () => this.ensureUnused(row),
          });
        });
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
  private expired(row: CopyRecord, tasks: Task[]) {
    if (row.draft) return row.invalidated || Date.now() - row.lastUsedAt >= 300000;
    const policy = this.policy(row);
    if (!tasks.length && policy.removeWithTask) return true;
    const settled = tasks.find((t) => !t.sideOf && t.box === "settled");
    const days = settled ? policy.removeSettledAfterDays : policy.removeAfterDays;
    const from = settled ? settled.settledAt : row.lastUsedAt;
    return !!days && from !== undefined && Date.now() - from >= days * 86400000;
  }
  async cleanup(scheduler: Scheduler, draftsOnly = false, draftId?: string) {
    for (const item of this.db.all("copies")) {
      if (this.shutdown.signal.aborted) return;
      if (draftsOnly && (!item.draft || (draftId && item.draftId !== draftId))) continue;
      let unlock: (() => void) | undefined;
      const ids: string[] = [];
      try {
        const row = this.record(item.workDir);
        if (
          !row ||
          (draftsOnly && (!row.draft || (draftId && row.draftId !== draftId))) ||
          !this.ledger.project(row.projectDir).trusted ||
          row.workspace.state === "removed"
        )
          continue;
        this.assertIdle(row, false);
        const tasks = this.tasks(row);
        if (
          row.restoring ||
          (!row.removing && (this.protected(row, tasks) || !this.expired(row, tasks)))
        )
          continue;
        unlock = scheduler.reserve(row.workDir);
        ids.push(...new Set([row.taskId, ...tasks.map((t) => t.taskId)]));
        for (const id of ids) this.runtime.changing.add(id);
        await this.remove(row, scheduler, false, true);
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
    if (
      row &&
      (row.restoring || row.recoveryPending || this.ledger.project(row.projectDir).recoveryPending)
    )
      throw new Error("recovery_pending");
  }
  async deleted(task: Task, scheduler: Scheduler) {
    const row = this.record(task.workDir);
    if (!row) return;
    const remaining = this.tasks(row);
    if (remaining.length) {
      const next = remaining.find((t) => !t.sideOf);
      if (next && row.taskId === task.taskId) {
        row.taskId = next.taskId;
        this.db.transaction(() => this.write(row));
      }
      return;
    }
    if (row.workspace.state === "removed")
      this.db.transaction(() => this.releaseSnapshots(row.workDir, this.ids(row)));
    if (!this.policy(row).removeWithTask || this.protected(row)) return;
    await this.remove(row, scheduler, false, true).catch(() => {});
  }
  references(root: string, keep: Set<string>) {
    for (const row of this.db.all("copies")) {
      if (
        sameRoot(row.workDir, root) &&
        (row.workspace.state !== "removed" || this.tasks(row).length)
      ) {
        if (row.baseline) keep.add(row.baseline);
        if (row.latest) keep.add(row.latest.id);
      }
      if (
        !sameRoot(row.projectDir, root) &&
        !row.layout?.members.some((m) => m.external && sameRoot(m.root, root))
      )
        continue;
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
      if (
        row.restoring ||
        row.workspace.state === "preparing" ||
        row.recoveryPending ||
        !this.ledger.project(row.projectDir).trusted
      )
        continue;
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
        row.restoring ||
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
      if (row && row.workspace.state !== "removed") await relocateCopy(row, this.runtime.git, root);
    }
  }
  relocate(task: Task, root: string) {
    const row = this.record(task.workDir);
    if (row) {
      const members = row.layout?.members ?? [];
      if ((row.tree || members.some((m) => m.tree)) && row.workspace.state === "missing")
        row.workspace.state = "ready";
      for (const m of members) if (!m.external) m.root = join(root, m.path);
      if (members.length) expose(row);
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
