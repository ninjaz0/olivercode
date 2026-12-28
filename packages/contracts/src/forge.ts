// The desktop retains the full plan. No URL, command, credential or replacement body
// can be supplied to execute. Times are Unix milliseconds.
import { z } from "zod";
import { GitApi, GitConnection, GitPushPlan } from "./git.ts";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export const ForgeHost = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/);
const login = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/);
const name = id
  .max(100)
  .regex(/^[a-zA-Z0-9_.-]+$/)
  .refine((s) => s !== "." && s !== "..");
const oid = z.string().regex(/^[a-f0-9]{40}$/);
const branch = id
  .max(255)
  .refine((s) => !/[\p{Cc}\p{Bidi_Control}~^:?*[\\\s]|\.\.|@\{|^[./-]|[./]$/u.test(s));
const number = z.int().positive();
const body = z.string().max(60000);
const title = id.max(256);
const plan = { planId: z.uuid(), version: id };
const action = { actionId: z.uuid() };
export const ForgeKind = z.enum([
  "gitlab",
  "gitea",
  "forgejo",
  "bitbucket",
  "bitbucketDC",
  "azure",
  "gitcafe",
  "origin",
  "tanstack",
]);
export type ForgeKind = z.infer<typeof ForgeKind>;
const segment = id
  .max(128)
  .regex(/^[\p{L}\p{N}_. -]+$/u)
  .refine((v) => v.trim() === v && v !== "." && v !== "..");
const namespace = id
  .max(512)
  .refine((s) => s.split("/").every((v) => segment.safeParse(v).success));
const remote = z.strictObject({
  host: ForgeHost,
  owner: namespace,
  name: segment,
  site: z.strictObject({ id: z.uuid(), kind: ForgeKind, origin: z.url() }),
});
export const ForgeRepo = z.union([
  z.strictObject({ host: ForgeHost, owner: login, name, site: z.never().optional() }),
  remote,
]);
export const ForgeSite = z.strictObject({
  repo: remote,
  account: login,
  auth: z.enum(["cli", "token"]),
  write: z.boolean(),
  publish: z.boolean().optional(),
  issues: z.boolean(),
});
export type ForgeSite = z.infer<typeof ForgeSite>;
export const ForgeConnect = z.strictObject({
  kind: ForgeKind,
  origin: id.max(2048),
  owner: namespace,
  name: segment,
  secret: id.max(8192).optional(),
  write: z.boolean(),
  publish: z.boolean().optional(),
  issues: z.boolean(),
});
export type ForgeConnect = z.infer<typeof ForgeConnect>;
export type ForgeRepo = z.infer<typeof ForgeRepo>;
// Only sites with a deterministic HTTPS clone URL can be offered as Git destinations.
export function siteGitUrl({ site, owner, name }: ForgeRepo): string | undefined {
  if (!site) return;
  const path = owner.split("/").map(encodeURIComponent).join("/");
  const slug = encodeURIComponent(name);
  switch (site.kind) {
    case "azure":
      return `${site.origin}/${path}/_git/${slug}`;
    case "bitbucketDC":
      return `${site.origin}/scm/${path}/${slug}.git`;
    case "gitlab":
    case "gitea":
    case "forgejo":
    case "bitbucket":
      return `${site.origin}/${path}/${slug}.git`;
  }
}
export const ForgeScope = z.strictObject({ repo: ForgeRepo, account: login });
export type ForgeScope = z.infer<typeof ForgeScope>;
const scope = ForgeScope.shape;
const pull = { ...scope, number };
const revision = { number, head: oid, base: oid };
const selected = { ...scope, ...revision };
const method = z.enum(["squash", "merge", "rebase"]);
const checks = z.enum(["passed", "running", "failed", "none", "unknown", "approval"]);
const state = z.enum(["open", "closed", "merged"]);
const review = z.enum(["approved", "changes", "required", "unknown"]);
const file = z.object({
  path: id,
  oldPath: id.optional(),
  additions: time,
  deletions: time,
  patch: z.string().optional(),
  fingerprint: id,
  viewed: z.enum(["viewed", "unviewed", "dismissed", "local", "unknown"]),
});
const commit = z.object({ oid, subject: z.string(), author: z.string() });
const run = z.object({
  id: number,
  name: id,
  attempt: number,
  state: checks,
  source: id.optional(),
});
const signature = {
  kind: z.literal("review"),
  ...revision,
  verdict: z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]),
  body,
  lines: z
    .array(
      z.strictObject({
        path: id.max(4096),
        line: number,
        side: z.enum(["LEFT", "RIGHT"]),
        body: body.min(1),
      }),
    )
    .max(100),
};
const threadLocation = z.object({
  id,
  path: id,
  side: z.enum(["LEFT", "RIGHT"]),
  line: number.optional(),
  startLine: number.optional(),
  outdated: z.boolean(),
});
export const ForgeThread = threadLocation.extend({
  version: id,
  resolved: z.boolean(),
  canResolve: z.boolean(),
  canReopen: z.boolean(),
  canReply: z.boolean(),
  incomplete: z.boolean(),
  context: z.string(),
  comments: z.array(z.object({ id, author: id, body: z.string(), at: time })),
});
export type ForgeThread = z.infer<typeof ForgeThread>;
const threadEdit = z
  .strictObject({
    threadId: id,
    version: id,
    body: body.min(1).optional(),
    resolved: z.boolean().optional(),
  })
  .refine((x) => (x.body !== undefined || x.resolved !== undefined) && x.body?.trim() !== "");
export const ForgeAction = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("publish"),
    taskId: id,
    head: oid,
    public: z.boolean().default(false),
  }),
  z.strictObject({ kind: z.literal("upload"), taskId: id, head: oid }),
  z.strictObject({
    kind: z.literal("open"),
    taskId: id,
    head: oid,
    baseBranch: branch,
    title,
    body,
    draft: z.boolean(),
    maintainers: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("copy"),
    ...revision,
    taskId: id,
    reviewTask: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal("edit"), ...revision, title, body }),
  z.strictObject({ kind: z.literal("maintainers"), ...revision, allow: z.boolean() }),
  z.strictObject({ kind: z.literal("comment"), ...revision, body: body.min(1) }),
  z.strictObject({
    kind: z.literal("threads"),
    ...revision,
    edits: z
      .array(threadEdit)
      .min(1)
      .max(100)
      .refine((items) => new Set(items.map((item) => item.threadId)).size === items.length),
  }),
  z.strictObject(signature),
  z.strictObject({
    kind: z.literal("request"),
    ...revision,
    reviewers: z.array(login).min(1).max(15),
  }),
  z.strictObject({
    kind: z.literal("view"),
    ...revision,
    path: id.max(4096),
    fingerprint: id,
    viewed: z.boolean(),
  }),
  z.strictObject({
    kind: z.enum(["rerun", "approveRun"]),
    ...revision,
    runId: number,
    attempt: number,
  }),
  z.strictObject({
    kind: z.enum(["merge", "auto"]),
    ...revision,
    method,
    removeCredits: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("replay"),
    ...revision,
    taskId: id,
    layers: z.array(z.strictObject(revision)).min(2).max(20),
  }),
  z.strictObject({
    kind: z.literal("stack"),
    ...revision,
    operation: z.enum(["merge", "auto", "cancelAuto", "close"]),
    method,
    layers: z.array(z.strictObject(revision)).min(1).max(20),
  }),
  z.strictObject({
    kind: z.enum([
      "close",
      "reopen",
      "deleteBranch",
      "revert",
      "ready",
      "draft",
      "queue",
      "dequeue",
      "cancelAuto",
    ]),
    ...revision,
  }),
]);
export type ForgeAction = z.infer<typeof ForgeAction>;
export const ForgeAbility = z.enum([
  "read",
  "open",
  "comment",
  "review",
  "request",
  "edit",
  "view",
  "run",
  "merge",
  "queue",
  "auto",
  "deleteBranch",
  "revert",
  "upload",
]);
export type ForgeAbility = z.infer<typeof ForgeAbility>;
export const ForgeAccess = z.object({
  id,
  defaultBranch: branch.optional(),
  private: z.boolean(),
  abilities: z.array(ForgeAbility),
  methods: z.array(method),
});
export type ForgeAccess = z.infer<typeof ForgeAccess>;
export const ForgePull = z.object({
  ...revision,
  id,
  title: z.string(),
  author: id,
  state,
  draft: z.boolean(),
  headBranch: branch,
  baseBranch: branch,
  source: ForgeRepo.nullable(),
  updatedAt: time,
  checks,
  review,
  requested: z.boolean(),
  ready: z.boolean().optional(),
  awaitingReview: z.boolean().optional(),
  labels: z.array(z.string()),
});
export type ForgePull = z.infer<typeof ForgePull>;

// Merging the current layer must never merge work stacked above it.
export function forgeLayers(
  stack: ForgePull[],
  current: number,
  operation: Extract<ForgeAction, { kind: "stack" }>["operation"],
) {
  const index = stack.findIndex((x) => x.number === current);
  if (index < 0) return [];
  return operation === "merge" ? stack.slice(0, index + 1) : stack;
}
export const ForgeDetail = ForgePull.extend({
  access: ForgeAccess,
  body: z.string(),
  additions: time,
  deletions: time,
  mergeable: z.enum(["clean", "conflict", "blocked", "unknown"]),
  queued: z.boolean(),
  auto: z.boolean(),
  reviewers: z.array(id),
  commits: z.array(commit),
  files: z.array(file),
  runs: z.array(run),
  threads: z.array(ForgeThread),
  timeline: z.array(z.object({ id, author: id, body: z.string(), at: time, kind: id })),
  artifacts: z.array(z.object({ id: number, name: id, bytes: time, expired: z.boolean() })),
  incomplete: z.array(
    z.enum(["threads", "timeline", "files", "commits", "runs", "artifacts", "viewed", "stack"]),
  ),
  stack: z.array(ForgePull),
  maintainerCanModify: z.boolean().optional(),
  webUrl: z.url().optional(),
  canPushBack: z.enum(["allowed", "fork", "denied", "deleted", "unknown"]),
  checkedAt: time,
});
export type ForgeDetail = z.infer<typeof ForgeDetail>;
export const ForgePlan = z.object({
  ...plan,
  ...scope,
  expiresAt: time,
  action: ForgeAction,
  threadTargets: z.array(threadLocation.extend({ excerpt: z.string() })).optional(),
  branch: branch.optional(),
  base: oid.optional(),
  baseBranch: branch.optional(),
  private: z.boolean(),
  commits: z.array(commit),
  sensitive: z.array(id),
  existing: number.optional(),
  bind: z.boolean().optional(),
  hooks: GitPushPlan.shape.hooks,
  localOnly: z.boolean().optional(),
  canPushBack: ForgeDetail.shape.canPushBack.optional(),
  source: ForgeRepo.nullable().optional(),
  previous: oid.optional(),
  mergeMessage: z.string().optional(),
  replayBranches: z.array(branch).optional(),
  copyConnection: GitConnection.optional(),
});
export type ForgePlan = z.infer<typeof ForgePlan>;
const outcome = z.enum([
  "done",
  "unchanged",
  "unknown",
  "merged",
  "queued",
  "automatic",
  "closed",
  "opened",
  "copied",
  "created",
  "uploaded",
  "existing",
]);
export const ForgeReceipt = z.object({
  outcome,
  number: number.optional(),
  taskId: id.optional(),
  linked: z.boolean().optional(),
  threads: z
    .array(
      z.object({
        threadId: id,
        outcome: z.enum(["done", "unknown", "unchanged"]),
        replied: z.boolean(),
        resolved: z.boolean().optional(),
        reason: id.optional(),
      }),
    )
    .optional(),
  layers: z.array(z.object({ number, outcome })).optional(),
});
export type ForgeReceipt = z.infer<typeof ForgeReceipt>;
export const ForgeConnection = z.object({
  host: ForgeHost,
  installed: z.boolean(),
  version: id.optional(),
  active: login.optional(),
  selected: login.optional(),
  accounts: z.array(
    z.object({
      login,
      active: z.boolean(),
      valid: z.boolean(),
      storage: z.enum(["secure", "plaintext", "unknown"]),
    }),
  ),
  api: z.enum(["ok", "missing", "login", "mismatch", "offline", "limited", "denied"]),
  git: z.enum(["unknown", "verified", "denied"]),
  access: ForgeAccess.optional(),
});
export type ForgeConnection = z.infer<typeof ForgeConnection>;
export const ForgeFilter = z.strictObject({
  query: z.string().max(200),
  who: z.enum(["all", "requested", "mine", "linked"]),
  state: z.union([state, z.literal("all"), z.literal("draft")]),
  check: z.union([checks, z.literal("all")]),
  readiness: z.enum(["all", "review", "ready"]).optional(),
  author: z.string().max(100),
  label: z.string().max(100),
  sort: z.enum(["updated", "number"]),
});
export type ForgeFilter = z.infer<typeof ForgeFilter>;
const view = z.strictObject({ name: title, filter: ForgeFilter });
export const ForgeDraft = z.strictObject({
  title: z.string().max(256),
  body,
  lines: signature.lines,
  verdict: signature.verdict,
});
export type ForgeDraft = z.infer<typeof ForgeDraft>;
const draftKey = {
  ...scope,
  number: time,
  head: oid,
  base: oid.optional(),
  kind: z.enum(["comment", "review", "open", "edit", "reply"]),
  threadId: id.optional(),
};
const watch = z.strictObject({
  mode: z.enum(["notify", "read"]),
  until: time,
  budget: z.int().min(1).max(10),
});
export const ForgeLink = z.object({
  ...pull,
  taskId: id,
  state,
  checks,
  head: oid,
  reviewTask: z.boolean().optional(),
  branch: branch.optional(),
  title: z.string().optional(),
  watch: watch.extend({ budget: time }).optional(),
  reason: id.optional(),
});
export type ForgeLink = z.infer<typeof ForgeLink>;
export const ForgeSetupPlan = z.object({
  ...plan,
  host: ForgeHost,
  kind: z.enum(["install", "login", "switch"]),
  account: login.optional(),
  release: id.optional(),
  url: z.url().optional(),
});
export type ForgeSetupPlan = z.infer<typeof ForgeSetupPlan>;

// Only this service is exposed to the renderer.
export const ForgeApi = {
  methods: {
    sites: { input: none, output: z.object({ sites: z.array(ForgeSite) }) },
    connectSite: { input: ForgeConnect, output: ForgeSite },
    forgetSite: { input: z.strictObject({ id: z.uuid() }), output: done },
    target: {
      input: z.strictObject({ taskId: id }),
      output: z.object({
        repo: ForgeRepo.optional(),
        url: id.optional(),
        head: oid.optional(),
        branch: branch.optional(),
        workDir: id,
      }),
    },
    connection: {
      input: z.strictObject({ host: ForgeHost, repo: ForgeRepo.optional() }),
      output: ForgeConnection,
    },
    setupPlan: {
      input: z.strictObject({
        host: ForgeHost,
        kind: ForgeSetupPlan.shape.kind,
        account: login.optional(),
      }),
      output: ForgeSetupPlan,
    },
    setup: { input: z.strictObject({ ...plan, ...action }), output: ForgeConnection },
    select: {
      input: z.strictObject({ ...scope, organization: z.boolean().optional() }),
      output: done,
    },
    cancel: { input: z.strictObject(action), output: done },
    list: {
      input: z.strictObject({ ...scope, page: number, taskId: id.optional() }),
      output: z.object({ pulls: z.array(ForgePull), more: z.boolean(), checkedAt: time }),
    },
    detail: { input: z.strictObject({ ...pull, taskId: id.optional() }), output: ForgeDetail },
    commit: {
      input: z.strictObject({ ...selected, oid }),
      output: z.object({ files: z.array(file), incomplete: z.boolean() }),
    },
    log: {
      input: z.strictObject({ ...selected, runId: number, attempt: number }),
      output: z.object({ text: z.string(), truncated: z.boolean() }),
    },
    plan: {
      input: z.strictObject({
        ...scope,
        action: ForgeAction,
        access: GitApi.methods.pushPlan.input.shape.access,
        actionId: z.uuid().optional(),
      }),
      output: ForgePlan,
    },
    execute: {
      input: z.strictObject({
        ...plan,
        ...action,
        copyAccess: GitApi.methods.clone.input.shape.access,
        confirmPublic: z.boolean().optional(),
        confirmRewrite: z.boolean().optional(),
        hookChoice: GitApi.methods.push.input.shape.hookChoice,
        checkedSensitive: z.boolean().optional(),
      }),
      output: ForgeReceipt,
    },
    views: { input: ForgeScope, output: z.object({ views: z.array(view) }) },
    saveView: {
      input: z.strictObject({ ...scope, name: title, filter: ForgeFilter.nullable() }),
      output: done,
    },
    draft: { input: z.strictObject(draftKey), output: z.object({ draft: ForgeDraft.optional() }) },
    saveDraft: {
      input: z.strictObject({ ...draftKey, draft: ForgeDraft.nullable() }),
      output: done,
    },
    links: { input: none, output: z.object({ links: z.array(ForgeLink) }) },
    link: {
      input: z.strictObject({
        ...pull,
        taskId: id,
        remove: z.boolean(),
        reviewTask: z.boolean().optional(),
      }),
      output: done,
    },
    watch: {
      input: z.strictObject({ ...pull, taskId: id, watch: watch.nullable() }),
      output: done,
    },
    guide: { input: z.strictObject(selected), output: z.object({ text: z.string().optional() }) },
    assist: {
      input: z.strictObject({
        ...selected,
        taskId: id,
        modelId: id.optional(),
        kind: z.enum(["guide", "conflict", "question", "feedback"]),
        question: z.string().max(1000).optional(),
      }),
      output: z.object({ text: z.string(), source: z.enum(["files", "model"]), head: oid }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("device"),
      ...action,
      code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
    }),
    z.object({ type: z.literal("links") }),
    z.object({ type: z.literal("notice"), ...pull, taskId: id, reason: id }),
    z.object({ type: z.literal("account"), host: ForgeHost }),
  ]),
} satisfies ServiceDef;

export interface ForgeDriver {
  identify(address: string, hosts: readonly string[]): ForgeRepo | undefined;
  capabilities(scope: ForgeScope): Promise<ForgeAccess>;
  read(scope: ForgeScope, number: number): Promise<ForgeDetail>;
  write(plan: ForgePlan, signal: AbortSignal): Promise<ForgeReceipt>;
}

// Line 31 supplies an authenticated device transport. A read-only route has no write operation.
export type ForgeRoute =
  | {
      deviceId: string;
      access: "read";
      driver: Pick<ForgeDriver, "identify" | "capabilities" | "read">;
    }
  | { deviceId: string; access: "write"; driver: ForgeDriver };
export interface ForgeRouter {
  resolve(deviceId: string, scope: ForgeScope): Promise<ForgeRoute | undefined>;
}

// Main process only. Scope is the selected host, repo and exact active login.
// No arbitrary paths, request headers, redirects, credentials or GraphQL documents.
const page = number.optional();
const issue = {
  title,
  body,
  labels: z.array(id.max(100)).max(100).optional(),
  assignees: z.array(login).max(10).optional(),
};
export const GitHubOperation = z.union([
  z.strictObject({
    method: z.literal("GET"),
    resource: z.enum(["issues", "labels", "assignees"]),
    page,
    state: z.enum(["open", "closed", "all"]).optional(),
  }),
  z.strictObject({
    method: z.literal("GET"),
    resource: z.enum(["issue", "comments", "timeline"]),
    number,
    page,
  }),
  z.strictObject({
    method: z.literal("POST"),
    resource: z.literal("issues"),
    body: z.strictObject(issue),
  }),
  z.strictObject({
    method: z.literal("POST"),
    resource: z.literal("comments"),
    number,
    body: z.strictObject({ body: body.min(1) }),
  }),
  z.strictObject({
    method: z.literal("PATCH"),
    resource: z.literal("issue"),
    number,
    body: z
      .strictObject({ ...issue, state: z.enum(["open", "closed"]) })
      .partial()
      .refine((value) => Object.values(value).some((x) => x !== undefined)),
  }),
]);
export type GitHubOperation = z.infer<typeof GitHubOperation>;
// Caller must plan and confirm a mutation and recheck the issue before calling.
// ServiceError codes: invalid_request, sensitive, gh_missing, outdated, login_required,
// account_mismatch, forbidden, not_found, rate_limited, offline, timeout, cancelled,
// invalid_response, too_large, rejected, busy, result_unknown. Read back on unknown.
// No automatic retries. Results are filtered JSON, validate the fields you consume.
export type GitHubRequest = (
  scope: ForgeScope,
  request: GitHubOperation,
  signal?: AbortSignal,
) => Promise<unknown>;

// Only real lines inside a hunk can be sent to the review API.
export function forgeLines(patch: string) {
  let left = 0,
    right = 0;
  return patch.split("\n").map((text, offset) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    let before: number | undefined, after: number | undefined;
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
    } else if (left || right) {
      if (/^[ -]/.test(text)) before = left++;
      if (/^[ +]/.test(text)) after = right++;
    }
    return { text, before, after, offset };
  });
}

// Text people wrote on purpose. Code such as `token = read()` must stay readable
// in a diff, and an edited description must go back exactly as it was. Only strings
// that can be nothing but a real credential count here.
export const credential =
  /\b(?:github_pat_\w{4,}|gh[pousr]_\w{4,}|sk-(?:proj-|ant-)?[\w-]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[\w.~+/-]{20,}|https?:\/\/[^\s/:@]+:[^\s/@]+@/;
