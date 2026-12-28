import {
  type ForgeAbility,
  ForgeAccess,
  ForgeDetail,
  ForgePull,
  type ForgeScope,
} from "@olivercode/contracts";
import { z } from "zod";
import type { Cli } from "./cli.ts";
import { codeOf, fail, hash, type Input, key, match, type Records, redact } from "./safety.ts";
import { discussions, fillContexts } from "./threads.ts";

type Row = Record<string, unknown>;
export const obj = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const rows = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
const nodes = (v: unknown) => rows(obj(v).nodes);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const actor = (v: unknown) => text(obj(v).login) || "ghost";
const date = (v: unknown) => Date.parse(text(v)) || 0;
export const root = ({ repo }: ForgeScope) => `repos/${repo.owner}/${repo.name}`;
const basics = `id nameWithOwner isPrivate isArchived viewerPermission defaultBranchRef{name}
 mergeCommitAllowed rebaseMergeAllowed squashMergeAllowed autoMergeAllowed`;
const fields = `id number title author{login} state isDraft updatedAt headRefName headRefOid baseRefName baseRefOid
 headRepository{nameWithOwner} labels(first:30){nodes{name}} reviewDecision
 reviewRequests(first:50){nodes{requestedReviewer{... on User{login} ... on Team{slug}}}}
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}`;
const query = (part: string, params = "") => `query ($owner:String!, $name:String!${params}) {
 viewer{login} repository(owner:$owner,name:$name){${basics} ${part}}}`;
const reviewers = (p: Row) =>
  nodes(p.reviewRequests)
    .map((r) => obj(r.requestedReviewer))
    .map((r) => text(r.login) || text(r.slug))
    .filter(Boolean);
function state(v: unknown): ForgePull["checks"] {
  switch (text(v).toLowerCase()) {
    case "success":
    case "skipped":
    case "neutral":
      return "passed";
    case "failure":
    case "error":
    case "cancelled":
    case "timed_out":
    case "stale":
    case "startup_failure":
      return "failed";
    case "pending":
    case "expected":
    case "queued":
    case "in_progress":
    case "waiting":
    case "requested":
      return "running";
    case "action_required":
      return "approval";
    default:
      return v ? "unknown" : "none";
  }
}
function pull(scope: ForgeScope, p: Row) {
  const [owner, name] = text(obj(p.headRepository).nameWithOwner).split("/");
  const status = obj(obj(nodes(p.commits)[0]?.commit).statusCheckRollup);
  return ForgePull.parse({
    id: p.id,
    number: p.number,
    title: p.title,
    author: actor(p.author),
    state: text(p.state).toLowerCase(),
    draft: p.isDraft,
    updatedAt: date(p.updatedAt),
    head: p.headRefOid,
    base: p.baseRefOid,
    headBranch: p.headRefName,
    baseBranch: p.baseRefName,
    source: owner && name ? { host: scope.repo.host, owner, name } : null,
    checks: state(status.state),
    awaitingReview:
      p.state === "OPEN" &&
      !p.isDraft &&
      (p.reviewDecision === "REVIEW_REQUIRED" || reviewers(p).length > 0),
    ready:
      p.state === "OPEN" &&
      p.isDraft === false &&
      p.mergeable === "MERGEABLE" &&
      p.mergeStateStatus === "CLEAN" &&
      !p.autoMergeRequest &&
      ["passed", "none"].includes(state(status.state)) &&
      !["REVIEW_REQUIRED", "CHANGES_REQUESTED"].includes(text(p.reviewDecision)),
    review:
      (
        {
          APPROVED: "approved",
          CHANGES_REQUESTED: "changes",
          REVIEW_REQUIRED: "required",
        } as Record<string, string>
      )[text(p.reviewDecision)] ?? "unknown",
    requested: reviewers(p).includes(scope.account),
    labels: nodes(p.labels).map((x) => x.name),
  });
}
function access(r: Row, scope: ForgeScope, p?: Row, queue = false, viewed = false) {
  const write = ["ADMIN", "MAINTAIN", "WRITE"].includes(text(r.viewerPermission));
  const editable = write || actor(p?.author) === scope.account;
  const abilities: ForgeAbility[] = ["read"];
  const methods: ForgeAccess["methods"] = [];
  if (r.isArchived === false) {
    if (write) {
      if (r.mergeCommitAllowed === true) methods.push("merge");
      if (r.squashMergeAllowed === true) methods.push("squash");
      if (r.rebaseMergeAllowed === true) methods.push("rebase");
      abilities.push("upload", "open", "run", "revert");
      if (methods.length) {
        abilities.push("merge");
        if (queue) abilities.push("queue");
        if (r.autoMergeAllowed === true) abilities.push("auto");
      }
      if (
        p &&
        obj(p.headRepository).nameWithOwner === r.nameWithOwner &&
        obj(p.headRef).id &&
        obj(obj(p.headRef).target).oid === p.headRefOid &&
        p.headRefName !== obj(r.defaultBranchRef).name &&
        p.headRefName !== p.baseRefName &&
        !obj(p.headRef).branchProtectionRule
      )
        abilities.push("deleteBranch");
    }
    if (p) {
      if (editable && p.viewerCanUpdate === true) abilities.push("edit", "request");
      if (p.viewerCanComment === true) abilities.push("comment", "review");
      if (viewed) abilities.push("view");
    }
  }
  return ForgeAccess.parse({
    id: r.id,
    private: r.isPrivate,
    defaultBranch: obj(r.defaultBranchRef).name,
    abilities,
    methods,
  });
}
function files(
  raw: Row[],
  viewed: Row[] = [],
  local?: (path: string, fp: string) => boolean | undefined,
) {
  let remaining = 1024 * 1024;
  return raw.map((f) => {
    const path = z.string().parse(f.filename),
      fingerprint = hash([path, f.sha, f.previous_filename, f.patch]);
    const v = viewed.find((x) => x.path === path)?.viewerViewedState;
    const marked = local?.(path, fingerprint);
    const patch = text(f.patch);
    const include = !!patch && patch.length <= remaining;
    if (include) remaining -= patch.length;
    return {
      path,
      oldPath: f.previous_filename,
      additions: f.additions,
      deletions: f.deletions,
      fingerprint,
      patch: include ? patch : undefined,
      viewed:
        marked === true
          ? "local"
          : marked === false
            ? "unviewed"
            : v
              ? text(v).toLowerCase()
              : "unknown",
    };
  });
}
export function stackOf(current: ForgePull, all: ForgePull[], repo: ForgeScope["repo"]) {
  if (!match(current.source, repo)) return [];
  const chain = [current],
    seen = new Set([current.number]);
  for (const up of [false, true]) {
    let layer = current;
    while (chain.length < 20) {
      const next = all.filter(
        (x) =>
          !seen.has(x.number) &&
          match(x.source, repo) &&
          x.state === "open" &&
          (up
            ? x.baseBranch === layer.headBranch && x.base === layer.head
            : x.headBranch === layer.baseBranch && x.head === layer.base),
      );
      if (next.length !== 1 || !next[0]) break;
      layer = next[0];
      seen.add(layer.number);
      if (up) chain.push(layer);
      else chain.unshift(layer);
    }
  }
  return chain.length > 1 ? chain : [];
}
export const localKey = (s: ForgeScope, n: number, head: string, path: string, fp: string) =>
  key(s, n, head, path, fp);
export function github(cli: Cli, store: Records) {
  async function graph(s: ForgeScope, q: string, variables: Row = {}, signal?: AbortSignal) {
    const { host, owner, name } = s.repo;
    const r = obj(
      await cli.api(
        host,
        "graphql",
        { query: q, variables: { owner, name, ...variables } },
        "POST",
        signal,
      ),
    );
    const data = obj(r.data);
    if (rows(r.errors).length) fail("unsupported");
    if (actor(data.viewer) !== s.account) fail("account_mismatch");
    const repo = obj(data.repository);
    if (!repo.id) fail("not_found");
    if (text(repo.nameWithOwner).toLowerCase() !== `${owner}/${name}`.toLowerCase())
      fail("stale_plan");
    return repo;
  }
  const rest = async (s: ForgeScope, path: string, signal?: AbortSignal) =>
    cli.api(s.repo.host, root(s) + path, undefined, "GET", signal);
  async function capabilities(s: ForgeScope) {
    return access(await graph(s, query("")), s);
  }
  async function refs(s: ForgeScope, branch: string, baseBranch?: string, signal?: AbortSignal) {
    const r = await graph(
      s,
      query(
        `source:ref(qualifiedName:$source){target{oid}} base:ref(qualifiedName:$base){target{oid}}
 pullRequests(headRefName:$head,states:[OPEN],first:30){nodes{${fields}} pageInfo{hasNextPage}}`,
        ", $source:String!,$base:String!,$head:String!",
      ),
      { source: `refs/heads/${branch}`, base: `refs/heads/${baseBranch ?? branch}`, head: branch },
      signal,
    );
    if (obj(obj(r.pullRequests).pageInfo).hasNextPage) fail("too_large");
    const head = obj(obj(r.source).target).oid,
      base = obj(obj(r.base).target).oid;
    return {
      access: access(r, s),
      head,
      base,
      existing: nodes(r.pullRequests)
        .map((x) => pull(s, x))
        .find(
          (p) =>
            p.state === "open" &&
            p.headBranch === branch &&
            p.baseBranch === baseBranch &&
            p.head === head &&
            p.base === base &&
            match(p.source, s.repo),
        )?.number,
    };
  }
  async function list(s: Input<"list">, signal?: AbortSignal) {
    await cli.verify(s, signal);
    const stubs = z
      .array(z.object({ node_id: z.string() }))
      .parse(await rest(s, `/pulls?state=all&sort=updated&per_page=50&page=${s.page}`, signal));
    const pulls: ForgePull[] = [];
    if (stubs.length) {
      const r = obj(
        await cli.api(
          s.repo.host,
          "graphql",
          {
            query: `query($ids:[ID!]!){viewer{login} nodes(ids:$ids){... on PullRequest{repository{nameWithOwner} mergeable mergeStateStatus autoMergeRequest{enabledAt} ${fields}}}}`,
            variables: { ids: stubs.map((x) => x.node_id) },
          },
          "POST",
          signal,
        ),
      );
      const data = obj(r.data);
      if (actor(data.viewer) !== s.account) fail("account_mismatch");
      for (const row of rows(data.nodes)) {
        if (
          text(obj(row.repository).nameWithOwner).toLowerCase() !==
          `${s.repo.owner}/${s.repo.name}`.toLowerCase()
        )
          fail("stale_plan");
        pulls.push(pull(s, row));
      }
      if (pulls.length !== stubs.length) fail("invalid_response");
    }
    return { pulls, more: pulls.length === 50, checkedAt: Date.now() };
  }
  async function inspect(s: ForgeScope, number: number, signal?: AbortSignal) {
    const repo = await graph(
      s,
      query(
        `pullRequest(number:$number){${fields} body additions deletions mergeable mergeStateStatus
 viewerCanUpdate viewerCanComment autoMergeRequest{enabledAt} headRef{id target{oid} branchProtectionRule{id}}}`,
        ",$number:Int!",
      ),
      { number },
      signal,
    );
    const p = obj(repo.pullRequest);
    if (!p.id) fail("not_found");
    const item = pull(s, p);
    if (item.number !== number) fail("stale_plan");
    return { repo, p, item };
  }
  // A quiet watch needs neither patches nor build artifacts. Fetch recent
  // feedback and check state together. Resolve full details only for an AI request.
  async function observe(s: ForgeScope, number: number, signal?: AbortSignal) {
    await cli.verify(s, signal);
    const watchPage = (after?: string) =>
      graph(
        s,
        query(
          `pullRequest(number:$number){${fields} mergeable
comments(last:30){nodes{id author{login} body}}
reviews(last:30){nodes{id author{login} body state}}
reviewThreads(first:100,after:$after){nodes{comments(last:20){nodes{id author{login} updatedAt}}} pageInfo{hasNextPage endCursor}}}`,
          ",$number:Int!,$after:String",
        ),
        { number, after },
        signal,
      );
    const r = await watchPage();
    const p = obj(r.pullRequest);
    if (p.number !== number) fail("not_found");
    const item = pull(s, p);
    const feedback = [...nodes(p.comments), ...nodes(p.reviews)]
      .filter(
        (row) =>
          actor(row.author) !== s.account &&
          (text(row.body).trim() || row.state === "CHANGES_REQUESTED"),
      )
      .map((row) => [row.id, row.state, row.body]);
    let page = p.reviewThreads;
    const seen = new Set<string>();
    while (page) {
      for (const thread of nodes(page))
        for (const c of nodes(thread.comments))
          if (actor(c.author) !== s.account) feedback.push([c.id, c.updatedAt]);
      const info = obj(obj(page).pageInfo);
      if (!info.hasNextPage) break;
      const cursor = text(info.endCursor);
      if (!cursor || seen.has(cursor) || seen.size >= 20) fail("too_large");
      seen.add(cursor);
      const next = obj((await watchPage(cursor)).pullRequest);
      if (next.id !== p.id || next.headRefOid !== p.headRefOid) fail("stale_plan");
      page = next.reviewThreads;
    }
    return {
      feedback: hash(feedback),
      decision: item.review,
      state: item.state,
      checks: item.checks,
      conflict: p.mergeable === "CONFLICTING",
      head: item.head,
    };
  }
  async function read(s: ForgeScope, number: number, signal?: AbortSignal) {
    await cli.verify(s, signal);
    const { repo, p, item } = await inspect(s, number, signal);
    const incomplete: ForgeDetail["incomplete"] = [];
    const get = async (part: (typeof incomplete)[number], path: string, field?: string) => {
      try {
        const response = await rest(
          s,
          `${path + (path.includes("?") ? "&" : "?")}per_page=100`,
          signal,
        );
        const data = field ? obj(response)[field] : response;
        if (!Array.isArray(data)) fail("invalid_response");
        if (data.length >= 100) incomplete.push(part);
        return rows(data);
      } catch (e) {
        if (!["not_found", "forbidden", "too_large", "unsupported"].includes(codeOf(e))) throw e;
        incomplete.push(part);
        return [];
      }
    };
    const optional = async (fn: () => Promise<Row>) =>
      fn().catch((e: unknown) => {
        if (!["unsupported", "forbidden", "rejected", "too_large"].includes(codeOf(e))) throw e;
        return {} as Row;
      });
    const path = `/pulls/${number}`;
    const [raw, history, events] = await Promise.all([
      get("files", `${path}/files`),
      get("commits", `${path}/commits`),
      get("timeline", `/issues/${number}/timeline`),
    ]);
    const [jobs, bundles, review] = await Promise.all([
      get("runs", `/actions/runs?head_sha=${item.head}`, "workflow_runs"),
      get("artifacts", "/actions/artifacts", "artifacts"),
      optional(() =>
        graph(
          s,
          query(
            "pullRequest(number:$number){files(first:100){nodes{path viewerViewedState} pageInfo{hasNextPage}}}",
            ",$number:Int!",
          ),
          { number },
          signal,
        ),
      ),
    ]);
    const viewed = obj(obj(review.pullRequest).files);
    if (!viewed.nodes || obj(viewed.pageInfo).hasNextPage) incomplete.push("viewed");
    const [queue, related] = await Promise.all([
      optional(() =>
        graph(
          s,
          query(
            "mergeQueue(branch:$branch){id} pullRequest(number:$number){mergeQueueEntry{id}}",
            ",$number:Int!,$branch:String!",
          ),
          { number, branch: item.baseBranch },
          signal,
        ),
      ),
      list({ repo: s.repo, account: s.account, page: 1 }, signal).catch(() => ({
        pulls: [],
        more: true,
      })),
    ]);
    if (related.more) incomplete.push("stack");
    const grants = access(repo, s, p, !!queue.mergeQueue, !!viewed.nodes);
    const runs = jobs
      .filter((x) => x.head_sha === item.head)
      .map((x) => ({
        id: x.id,
        name: x.name || x.display_title || "GitHub Actions",
        attempt: x.run_attempt,
        state: state(x.conclusion || x.status),
        source: obj(x.head_repository).full_name,
      }));
    // This permission belongs to the author's fork. A missing field on an
    // older host must not hide the rest of the pull request.
    let maintainerCanModify: boolean | undefined;
    if (
      item.state === "open" &&
      item.author === s.account &&
      item.source &&
      !match(item.source, s.repo) &&
      p.headRef &&
      grants.abilities.includes("edit")
    ) {
      const rights = await optional(async () => obj(await rest(s, path, signal)));
      if (
        rights.node_id === item.id &&
        obj(rights.head).sha === item.head &&
        obj(rights.base).sha === item.base &&
        typeof rights.maintainer_can_modify === "boolean"
      )
        maintainerCanModify = rights.maintainer_can_modify;
    }
    const discussion = await discussions(
      cli,
      s,
      { ...item, repoId: String(repo.id) },
      signal,
    ).all();
    if (discussion.incomplete) incomplete.push("threads");
    const check = await inspect(s, number, signal);
    if (hash(check.item) !== hash(item) || check.repo.id !== repo.id) fail("stale_plan");
    const detail = ForgeDetail.parse({
      ...item,
      access: grants,
      maintainerCanModify,
      body: text(p.body),
      additions: p.additions,
      deletions: p.deletions,
      mergeable:
        p.mergeable === "CONFLICTING"
          ? "conflict"
          : p.mergeable !== "MERGEABLE"
            ? "unknown"
            : p.mergeStateStatus === "CLEAN"
              ? "clean"
              : "blocked",
      ready: item.ready && !obj(queue.pullRequest).mergeQueueEntry,
      queued: !!obj(queue.pullRequest).mergeQueueEntry,
      auto: !!p.autoMergeRequest,
      reviewers: reviewers(p),
      commits: history.map((c) => ({
        oid: c.sha,
        subject: text(obj(c.commit).message).split("\n")[0],
        author: text(obj(obj(c.commit).author).name) || actor(c.author),
      })),
      files: files(raw, nodes(viewed), (path, fp) =>
        store.get("viewed", localKey(s, number, item.head, path, fp), z.boolean()),
      ),
      runs,
      threads: discussion.threads,
      timeline: events.map((e) => ({
        id: String(e.node_id ?? e.id ?? hash(e)),
        author: actor(e.user ?? e.actor),
        body: text(e.body),
        at: date(e.created_at ?? e.submitted_at),
        kind: text(e.state || e.event) || "updated",
      })),
      artifacts: bundles
        .filter(
          (x) =>
            obj(x.workflow_run).head_sha === item.head &&
            runs.some((r) => r.id === obj(x.workflow_run).id),
        )
        .map((x) => ({ id: x.id, name: x.name, bytes: x.size_in_bytes, expired: x.expired })),
      incomplete,
      stack: stackOf(item, related.pulls, s.repo),
      canPushBack:
        !item.source || !p.headRef
          ? "deleted"
          : !match(item.source, s.repo)
            ? "fork"
            : !grants.abilities.includes("upload")
              ? "denied"
              : obj(p.headRef).branchProtectionRule
                ? "unknown"
                : "allowed",
      checkedAt: Date.now(),
    });
    fillContexts(detail);
    return {
      detail,
      refId: text(obj(p.headRef).id),
      messages: history.map((c) => text(obj(c.commit).message)),
    };
  }
  async function selected(input: Input<"detail"> & Pick<ForgePull, "head" | "base">) {
    const { detail } = await read(input, input.number);
    if (input.head !== detail.head || input.base !== detail.base) fail("stale_plan");
    return detail;
  }
  async function commit(input: Input<"commit">) {
    const d = await selected(input);
    if (!d.commits.some((x) => x.oid === input.oid)) fail();
    const data = obj(await rest(input, `/commits/${input.oid}`));
    if (data.sha !== input.oid) fail("stale_plan");
    const raw = rows(data.files);
    return {
      files: ForgeDetail.shape.files.parse(files(raw)),
      incomplete: !data.files || raw.length >= 300,
    };
  }
  async function log(input: Input<"log">) {
    const d = await selected(input);
    if (!d.runs.some((x) => x.id === input.runId && x.attempt === input.attempt))
      fail("stale_plan");
    await cli.verify(input);
    const { host, owner, name } = input.repo;
    const out = redact(
      await cli.run([
        "run",
        "view",
        String(input.runId),
        "--repo",
        `${host}/${owner}/${name}`,
        "--attempt",
        String(input.attempt),
        "--log",
      ]),
    );
    return { text: out.slice(-200000), truncated: out.length > 200000 };
  }
  return { read, observe, inspect, selected, refs, capabilities, list, commit, log, rest };
}
export type GitHub = ReturnType<typeof github>;
