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
const destination = { ...operation, parent: id, name: id.max(150) };
const target = { remote: id, url: id, branch: ref };
const result = z.object({ projectDir: id, git: z.boolean() });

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
    checkedAt: time,
    refreshedAt: time.optional(),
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
export const GitPick = z.strictObject({ path: id, version: z.enum(["picked", "whole"]) });
export type GitPick = z.infer<typeof GitPick>;
export const GitCommitPlan = z.object({
  ...version,
  root: id,
  branch: ref.optional(),
  head: oid.optional(),
  author: author.optional(),
  files: z.array(
    z.object({
      path: id,
      origin: z.enum(["task", "previous", "unknown"]),
      picked: z.boolean(),
      working: z.boolean(),
      kind: z.enum(["added", "modified", "deleted"]),
    }),
  ),
});
export type GitCommitPlan = z.infer<typeof GitCommitPlan>;
export const GitPushPlan = z.object({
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
]);
export type GitMove = z.infer<typeof GitMove>;
export const GitBranchPlan = z.object({
  ...version,
  root: id,
  move: GitMove,
  branch: ref.optional(),
  head: oid,
  target: oid,
  dirty: z.boolean(),
  affected: z.array(z.object({ taskId: id, title: z.string(), busy: z.boolean() })),
});
export type GitBranchPlan = z.infer<typeof GitBranchPlan>;
export const GitPreparation = z.object({
  ...version,
  source: id,
  command: id,
  directory: id,
  copy: z.boolean(),
});
export type GitPreparation = z.infer<typeof GitPreparation>;
export const GitApi = {
  methods: {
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
        picks: z.array(GitPick).min(1).max(10000),
        message: id.max(16384),
        author: author.optional(),
      }),
      output: z.object({
        committedOid: oid,
        indexState: z.enum(["synced", "check"]),
        checkPaths: z.array(id),
      }),
    },
    pushTarget: {
      input: z.strictObject({ ...at, expectedHead: oid.optional() }),
      output: z.object({ ...target, ...version, source: ref, head: oid }),
    },
    pushPlan: {
      input: z.strictObject({ ...execute, ...operation }),
      output: GitPushPlan,
    },
    push: {
      input: z.strictObject({ ...execute, ...operation }),
      output: z.object({ head: oid, outcome: z.enum(["verified", "unchanged", "unknown"]) }),
    },
    refreshPlan: {
      input: z.strictObject(at),
      output: z.object({ ...version, ...target }),
    },
    refresh: { input: z.strictObject({ ...execute, ...operation }), output: GitStatus },
    branchPlan: { input: z.strictObject({ ...at, move: GitMove }), output: GitBranchPlan },
    applyBranch: { input: z.strictObject(execute), output: GitStatus },
    create: { input: z.strictObject({ ...destination, git: z.boolean() }), output: result },
    clone: { input: z.strictObject({ ...destination, url: id.max(2048) }), output: result },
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
      phase: z.enum(["connecting", "receiving", "resolving", "checking", "sending", "preparing"]),
      percent: z.int().min(0).max(100).optional(),
    }),
  ]),
} satisfies ServiceDef;
