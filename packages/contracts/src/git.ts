// Git paths are relative to the whole checkout. The main process verifies its own
// grants and retains plan contents. No renderer-supplied argv, refspec or shell.
import { z } from "zod";
import { Change, FileDiff } from "./index.ts";
import { done, id, type ServiceDef, time } from "./service.ts";

const at = { workDir: id };
const operation = { actionId: z.uuid() };
const version = { planId: z.uuid(), version: id };
const execute = { ...at, ...version };
const page = { offset: time.optional(), limit: z.int().min(1).max(200).optional() };
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ref = z.string().min(1).max(1024);
const author = z.strictObject({ name: id.max(200), email: id.max(320) });
const access = z
  .strictObject({ ...version, choice: z.enum(["once", "remember", "saved", "anonymous"]) })
  .optional();
export const GitConnection = z.object({
  ...version,
  host: id,
  method: z.enum(["ssh", "https"]),
  helper: id.optional(),
  fingerprints: z.array(id),
  approved: z.boolean(),
});
export type GitConnection = z.infer<typeof GitConnection>;
const destination = { ...operation, parent: id, name: id.max(150) };
const target = { remote: id, url: id, branch: ref };
const depth = z.int().min(1).max(1000000).optional();
const result = z.object({ projectDir: id, git: z.boolean(), skipped: z.array(id).optional() });

export const GitReceipt = z.object({
  id: z.uuid(),
  branch: id,
  head: oid,
  previous: oid.optional(),
  at: time,
  count: time,
  outcome: z.enum(["saved", "check", "verified", "unchanged", "unknown"]),
});
export type GitReceipt = z.infer<typeof GitReceipt>;
export const GitStatus = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder") }),
  // A grant for a subdirectory does not grant access to sibling files.
  z.object({ kind: z.literal("needs_root"), root: id }),
  z.object({
    kind: z.literal("git"),
    root: id,
    branch: ref.optional(),
    head: oid.optional(),
    upstream: ref.optional(),
    ahead: time.optional(),
    behind: time.optional(),
    main: ref.optional(),
    dirty: z.boolean(),
    conflicted: z.boolean(),
    readOnly: z
      .enum(["external_worktree", "submodules", "sparse", "included_config", "rewrites"])
      .optional(),
    checkedAt: time,
    lastCommit: GitReceipt.optional(),
    lastUpload: GitReceipt.optional(),
    refreshedAt: time.optional(),
    autoSkipped: id.optional(),
  }),
]);
export type GitStatus = z.infer<typeof GitStatus>;

export const GitBranch = z.object({
  ref,
  name: ref,
  oid,
  remote: z.boolean(),
  current: z.boolean(),
  occupied: z.boolean(),
});
export type GitBranch = z.infer<typeof GitBranch>;
export const GitCommit = z.object({
  oid,
  subject: z.string(),
  author: z.string(),
  at: time,
  identity: z.enum(["mine", "other", "unknown"]),
});
export type GitCommit = z.infer<typeof GitCommit>;
export const GitSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("working") }),
  z.strictObject({ kind: z.literal("main"), base: ref.optional(), includeWorking: z.boolean() }),
  z.strictObject({ kind: z.literal("commit"), oid }),
]);
export type GitSource = z.infer<typeof GitSource>;
export const GitChanges = z.object({
  viewId: z.uuid(),
  base: ref.optional(),
  left: oid.optional(),
  right: oid.optional(),
  includeWorking: z.boolean(),
  truncated: z.boolean(),
  changes: z.array(z.lazy(() => Change)),
});
export type GitChanges = z.infer<typeof GitChanges>;
export const GitPick = z.strictObject({
  path: id,
  version: z.enum(["picked", "whole"]),
  useDiskEndings: z.boolean().optional(),
});
export type GitPick = z.infer<typeof GitPick>;
export const GitHook = z.object({
  name: id,
  path: id,
  content: z.string(),
  digest: id,
  approved: z.boolean(),
  dependencies: z.array(z.object({ path: id, content: z.string() })),
});
export type GitHook = z.infer<typeof GitHook>;
const hooks = z.array(GitHook).optional();
const hookChoice = z.enum(["run", "remember", "skip"]).optional();
export const GitPermission = z.object({ id, name: id, kind: z.enum(["hook", "host", "lfs"]) });
export type GitPermission = z.infer<typeof GitPermission>;
export const GitCommitPlan = z.object({
  ...version,
  root: id,
  branch: ref.optional(),
  head: oid.optional(),
  author: author.optional(),
  savedAuthor: z.boolean().optional(),
  hooks,
  signing: z.boolean().optional(),
  lfs: id.optional(),
  files: z.array(
    z.object({
      path: id,
      origin: z.enum(["task", "previous", "unknown"]),
      picked: z.boolean(),
      working: z.boolean(),
      filter: id.optional(),
      keepEndings: z.enum(["LF", "CRLF"]).optional(),
      kind: z.enum(["added", "modified", "deleted"]),
    }),
  ),
});
export type GitCommitPlan = z.infer<typeof GitCommitPlan>;
export const GitPushPlan = z.object({
  hooks,
  ...version,
  ...target,
  source: ref,
  head: oid,
  previous: oid.optional(),
  commits: z.array(GitCommit),
});
export type GitPushPlan = z.infer<typeof GitPushPlan>;
export const GitMove = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create"),
    name: ref,
    from: ref.optional(),
    switchTo: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("switch"), name: ref }),
  z.strictObject({ kind: z.literal("forward") }),
  z.strictObject({ kind: z.literal("delete"), name: ref }),
]);
export type GitMove = z.infer<typeof GitMove>;
export const GitBranchPlan = z.object({
  ...version,
  root: id,
  move: GitMove,
  branch: ref.optional(),
  head: oid,
  target: oid,
  unmerged: time.optional(),
  dirty: z.boolean(),
  affected: z.array(z.object({ taskId: id, title: z.string(), busy: z.boolean() })),
});
export type GitBranchPlan = z.infer<typeof GitBranchPlan>;
export const GitPreparation = z.object({
  layout: z.enum(["create", "remove"]).optional(),
  ...version,
  source: id,
  shell: z.enum(["cmd.exe", "PowerShell", "/bin/sh"]),
  command: id,
  directory: id,
  copy: z.boolean(),
});
export type GitPreparation = z.infer<typeof GitPreparation>;
export const GitApi = {
  methods: {
    connection: {
      input: z.strictObject({ ...operation, url: id.max(2048) }),
      output: GitConnection,
    },
    permissions: {
      input: z.strictObject({}),
      output: z.object({ permissions: z.array(GitPermission) }),
    },
    revoke: { input: z.strictObject({ id }), output: done },
    status: { input: z.strictObject(at), output: GitStatus },
    branches: {
      input: z.strictObject({ ...at, ...page, query: z.string().max(256).optional() }),
      output: z.object({ branches: z.array(GitBranch), more: z.boolean() }),
    },
    commits: {
      input: z.strictObject({ ...at, ...page, uniqueTo: ref.optional(), head: oid.optional() }),
      output: z.object({ head: oid.optional(), commits: z.array(GitCommit), more: z.boolean() }),
    },
    changes: {
      input: z.strictObject({ ...at, source: GitSource }),
      output: GitChanges,
    },
    file: {
      input: z.strictObject({ ...at, viewId: z.uuid(), path: id }),
      output: z.lazy(() => FileDiff),
    },
    commitPlan: {
      input: z.strictObject({ ...at, taskId: id.optional() }),
      output: GitCommitPlan,
    },
    commitFile: {
      input: z.strictObject({ ...execute, pick: GitPick }),
      output: z.lazy(() => FileDiff),
    },
    commit: {
      input: z.strictObject({
        ...execute,
        actionId: z.uuid().optional(),
        hookChoice,
        sign: z.boolean().optional(),
        useLfs: z.boolean().optional(),
        picks: z.array(GitPick).min(1).max(10000),
        message: id.max(16384),
        author: author.optional(),
      }),
      output: z.object({
        committedOid: oid,
        indexState: z.enum(["synced", "check"]),
        checkPaths: z.array(id),
        hookResult: z.enum(["changed", "failed", "skipped"]).optional(),
        authorSaveFailed: z.boolean().optional(),
      }),
    },
    pushTarget: {
      input: z.strictObject({ ...at, expectedHead: oid.optional() }),
      output: z.object({
        ...target,
        ...version,
        source: ref,
        head: oid,
        unconfirmed: GitReceipt.optional(),
      }),
    },
    checkUpload: {
      input: z.strictObject({ ...execute, ...operation, access }),
      output: GitReceipt,
    },
    pushPlan: {
      input: z.strictObject({ ...execute, ...operation, access }),
      output: GitPushPlan,
    },
    push: {
      input: z.strictObject({ ...execute, ...operation, hookChoice }),
      output: z.object({ head: oid, outcome: z.enum(["verified", "unchanged", "unknown"]) }),
    },
    refreshPlan: {
      input: z.strictObject(at),
      output: z.object({ ...version, ...target, autoKey: id.optional() }),
    },
    startPlan: {
      input: z.strictObject({ ...at, remoteRef: ref.optional() }),
      output: z.object({ ...version, ...target }),
    },
    fetchStart: {
      input: z.strictObject({ ...execute, ...operation, access }),
      output: z.object({ base: ref, baseCommit: oid }),
    },
    autoUpdate: {
      input: z.strictObject({ ...at, background: z.boolean() }),
      output: z.object({ result: id }),
    },
    remotes: {
      input: z.strictObject(at),
      output: z.object({ remotes: z.array(z.object({ name: id, url: id })) }),
    },
    writingContext: {
      input: z.strictObject({ ...at, base: ref.optional(), history: z.boolean().optional() }),
      output: z.object({
        template: z.string().optional(),
        titles: z.array(z.string()),
        tip: oid.optional(),
      }),
    },
    submodules: {
      input: z.strictObject(at),
      output: z.object({
        modules: z.array(
          z.object({ ...version, path: id, url: id, commit: oid, exists: z.boolean() }),
        ),
      }),
    },
    downloadModule: {
      input: z.strictObject({ ...execute, ...operation, access, depth }),
      output: done,
    },
    refresh: { input: z.strictObject({ ...execute, ...operation, access }), output: GitStatus },
    branchPlan: { input: z.strictObject({ ...at, move: GitMove }), output: GitBranchPlan },
    applyBranch: {
      input: z.strictObject({ ...execute, confirmUnmerged: z.boolean().optional() }),
      output: GitStatus,
    },
    create: { input: z.strictObject({ ...destination, git: z.boolean() }), output: result },
    clone: {
      input: z.strictObject({
        ...destination,
        url: id.max(2048),
        access,
        organized: z.boolean().optional(),
        depth,
        sparse: z.array(id.max(2048)).max(100).optional(),
        modules: z.enum(["none", "direct", "recursive"]).optional(),
        moduleDepth: depth,
        branch: ref.optional(),
      }),
      output: result,
    },
    preparations: {
      input: z.strictObject({ ...at, copy: z.boolean() }),
      output: z.object({ candidates: z.array(GitPreparation) }),
    },
    // Copy plans can only run via create.copy.setupPlanId before the first AI session.
    prepare: {
      input: z.strictObject({ ...execute, ...operation }),
      output: z.object({ exitCode: z.int() }),
    },
    cancel: { input: z.strictObject(operation), output: done },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("changed"), ...at }),
    z.object({
      type: z.literal("progress"),
      ...operation,
      phase: z.enum([
        "connecting",
        "receiving",
        "resolving",
        "checking",
        "sending",
        "preparing",
        "hooks",
        "signing",
      ]),
      percent: z.int().min(0).max(100).optional(),
    }),
  ]),
} satisfies ServiceDef;

// The folder preview and the desktop's existing-project check must agree.
export function downloadFolders(url: string) {
  const match =
    /^(?:(?:https|ssh):\/\/(?:[\w.-]+@)?([\w.-]+)(?::(\d+))?\/|[\w.-]+@([\w.-]+):)([^?#]+)$/i.exec(
      url,
    );
  if (!match) return [];
  const paths = match[4]?.replace(/\/$/, "").split("/") ?? [];
  const host = (match[1] ?? match[3] ?? "").toLowerCase();
  return [host + (match[2] ? `-${match[2]}` : ""), ...paths.slice(0, -1)];
}
