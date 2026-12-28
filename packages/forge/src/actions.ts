import {
  type ForgeAbility,
  type ForgeAction,
  type ForgeDetail,
  type ForgeReceipt,
  type ForgeScope,
  type ForgeThread,
  forgeLines,
} from "@olivercode/contracts";
import type { Cli } from "./cli.ts";
import { mergeMessage } from "./credits.ts";
import { type GitHub, localKey, obj, root } from "./github.ts";
import { codeOf, fail, hash, key, match, type Records } from "./safety.ts";
import { discussions } from "./threads.ts";
export type Edit = Extract<ForgeAction, { number: number }>;
type Snapshot = Awaited<ReturnType<GitHub["read"]>>;
type Outcome = ForgeReceipt["outcome"];
export function check(s: ForgeScope, a: Edit, d: ForgeDetail) {
  if (a.head !== d.head || a.base !== d.base || a.number !== d.number) fail("stale_plan");
  const require = (ability: ForgeAbility, condition = true) => {
    if (!condition || !d.access.abilities.includes(ability)) fail("forbidden");
  };
  if (a.kind === "copy") return require("read", !!d.source);
  if (a.kind === "deleteBranch")
    return require("deleteBranch", d.state === "merged" &&
      match(d.source, s.repo) &&
      d.canPushBack === "allowed");
  if (a.kind === "revert") return require("revert", d.state === "merged");
  if (a.kind === "reopen") return require("edit", d.state === "closed" && !!d.source);
  if (a.kind === "threads") {
    for (const edit of a.edits) {
      const t = d.threads.find((t) => t.id === edit.threadId);
      if (!t || t.incomplete || t.version !== edit.version || edit.resolved === t.resolved)
        fail("stale_plan");
      if (
        (edit.body && !t.canReply) ||
        (edit.resolved === true && !t.canResolve) ||
        (edit.resolved === false && !t.canReopen)
      )
        fail("forbidden");
    }
    return;
  }
  if (a.kind === "comment") return require("comment", !!a.body.trim());
  if (a.kind === "view")
    return require("read", d.files.some(
      (f) => f.path === a.path && a.fingerprint === f.fingerprint,
    ));
  if (d.state !== "open") fail("stale_plan");
  switch (a.kind) {
    case "replay":
    case "stack":
      fail();
      break;
    case "review":
      require("review", a.verdict === "COMMENT" || d.author !== s.account);
      if (a.verdict !== "APPROVE" && !a.body.trim() && !a.lines.length) fail();
      if (a.verdict === "REQUEST_CHANGES" && !a.body.trim()) fail();
      for (const line of a.lines) {
        const patch = d.files.find((f) => f.path === line.path)?.patch;
        if (
          !line.body.trim() ||
          !patch ||
          !forgeLines(patch).some((x) => (line.side === "LEFT" ? x.before : x.after) === line.line)
        )
          fail("stale_plan");
      }
      break;
    case "rerun":
    case "approveRun":
      require("run", d.runs.some(
        (r) =>
          r.id === a.runId &&
          r.attempt === a.attempt &&
          r.state === (a.kind === "rerun" ? "failed" : "approval"),
      ));
      break;
    case "request":
      require("request", !a.reviewers.includes(d.author));
      break;
    case "maintainers":
      require("edit", d.author === s.account &&
        d.canPushBack === "fork" &&
        d.maintainerCanModify !== undefined &&
        d.maintainerCanModify !== a.allow);
      break;
    case "edit":
    case "ready":
    case "draft":
    case "close":
      require("edit", a.kind === "ready" ? d.draft : a.kind === "draft" ? !d.draft : true);
      break;
    case "auto":
    case "merge":
      require(a.kind, d.access.methods.includes(a.method) &&
        !d.draft &&
        !d.queued &&
        !d.auto &&
        d.mergeable !== "conflict" &&
        (a.kind === "auto" ||
          (d.mergeable === "clean" &&
            d.review !== "changes" &&
            d.review !== "required" &&
            ["passed", "none"].includes(d.checks))));
      break;
    case "queue":
    case "dequeue":
      require("queue", a.kind === "dequeue"
        ? d.queued
        : !d.queued && !d.auto && !d.draft && d.mergeable !== "conflict");
      break;
    case "cancelAuto":
      require("auto", d.auto);
      break;
  }
}
export function stamp({ detail: d, refId }: Snapshot) {
  return hash([
    d.id,
    d.number,
    d.access,
    d.state,
    d.head,
    d.base,
    d.headBranch,
    d.baseBranch,
    d.updatedAt,
    d.checks,
    d.review,
    d.draft,
    d.queued,
    d.auto,
    d.mergeable,
    d.source,
    d.maintainerCanModify,
    refId,
    d.reviewers,
    d.title,
    d.body,
  ]);
}
export function edits(cli: Cli, gh: GitHub, store: Records) {
  async function submit(
    s: ForgeScope,
    a: Edit,
    { detail: d, refId, messages }: Snapshot,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const path = root(s),
      pull = `${path}/pulls/${a.number}`;
    const send = (url: string, body: unknown, method = "POST") =>
      cli.api(s.repo.host, url, body, method, signal);
    const mutate = async (name: string, input: unknown, selection = "clientMutationId") => {
      const type = `${name.charAt(0).toUpperCase() + name.slice(1)}Input`;
      const query = `mutation($input:${type}!){${name}(input:$input){${selection}}}`;
      const data = obj(await send("graphql", { query, variables: { input } }));
      if (data.errors || !obj(data.data)[name]) fail("result_unknown");
    };
    const pr = { pullRequestId: d.id };
    switch (a.kind) {
      case "threads":
      case "copy":
      case "replay":
      case "stack":
        return fail();
      case "maintainers": {
        const updated = obj(await send(pull, { maintainer_can_modify: a.allow }, "PATCH"));
        if (
          updated.node_id !== d.id ||
          obj(updated.head).sha !== d.head ||
          obj(updated.base).sha !== d.base ||
          updated.maintainer_can_modify !== a.allow
        )
          fail("result_unknown");
        break;
      }
      case "edit":
        // Leave out what the user did not touch, so it can never be overwritten.
        await send(
          pull,
          {
            ...(a.title !== d.title && { title: a.title }),
            ...(a.body !== d.body && { body: a.body }),
          },
          "PATCH",
        );
        break;
      case "request":
        await send(`${pull}/requested_reviewers`, { reviewers: a.reviewers });
        break;
      case "comment":
        await send(`${path}/issues/${a.number}/comments`, { body: a.body });
        break;
      case "review":
        await send(`${pull}/reviews`, {
          event: a.verdict,
          body: a.body,
          commit_id: a.head,
          comments: a.lines,
        });
        break;
      case "view": {
        const k = localKey(s, d.number, d.head, a.path, a.fingerprint);
        if (
          d.access.abilities.includes("view") &&
          d.files.some((f) => f.path === a.path && f.viewed !== "unknown")
        ) {
          await mutate(a.viewed ? "markFileAsViewed" : "unmarkFileAsViewed", {
            ...pr,
            path: a.path,
          });
          store.put("viewed", k, null);
        } else store.put("viewed", k, a.viewed);
        break;
      }
      case "rerun":
      case "approveRun":
        await send(
          `${path}/actions/runs/${a.runId}/${a.kind === "rerun" ? "rerun-failed-jobs" : "approve"}`,
          {},
        );
        break;
      case "merge": {
        const result = obj(
          await send(
            `${pull}/merge`,
            {
              merge_method: a.method,
              sha: d.head,
              ...(a.removeCredits &&
                a.method !== "rebase" && { commit_message: mergeMessage(a, d.body, messages) }),
            },
            "PUT",
          ),
        );
        if (result.merged !== true) fail("result_unknown");
        return "merged";
      }
      case "auto":
        await mutate("enablePullRequestAutoMerge", {
          ...pr,
          mergeMethod: a.method.toUpperCase(),
          ...(a.removeCredits &&
            a.method !== "rebase" && { commitBody: mergeMessage(a, d.body, messages) }),
          expectedHeadOid: d.head,
        });
        return "automatic";
      case "cancelAuto":
        await mutate("disablePullRequestAutoMerge", pr);
        break;
      case "queue":
        await mutate("enqueuePullRequest", { ...pr, expectedHeadOid: d.head });
        return "queued";
      case "dequeue":
        await mutate("dequeuePullRequest", pr);
        break;
      case "ready":
      case "draft":
        await mutate(
          a.kind === "ready" ? "markPullRequestReadyForReview" : "convertPullRequestToDraft",
          pr,
        );
        break;
      case "close":
      case "reopen":
        await send(pull, { state: a.kind === "close" ? "closed" : "open" }, "PATCH");
        return a.kind === "close" ? "closed" : "opened";
      case "deleteBranch":
        await mutate("deleteRef", { refId: refId || fail() });
        break;
      case "revert":
        await mutate("revertPullRequest", {
          ...pr,
          title: `撤回合并请求 #${a.number}`,
          draft: true,
        });
        break;
    }
    return "done";
  }
  async function reconcile(s: ForgeScope, a: Edit): Promise<Outcome> {
    const { detail: d } = await gh.read(s, a.number);
    if (d.head !== a.head || d.base !== a.base) return "unknown";
    switch (a.kind) {
      case "merge":
        if (d.state === "merged") return "merged";
        break;
      case "close":
        if (d.state === "closed") return "closed";
        break;
      case "reopen":
        if (d.state === "open") return "opened";
        break;
      case "maintainers":
        if (d.maintainerCanModify === a.allow) return "done";
        break;
      case "edit":
        if (d.title === a.title && d.body === a.body) return "done";
        break;
      case "auto":
        if (d.auto) return "automatic";
        break;
      case "queue":
        if (d.queued) return "queued";
        break;
      case "rerun":
        if (d.runs.some((r) => r.id === a.runId && r.attempt > a.attempt)) return "done";
        break;
      case "request":
        if (a.reviewers.every((x) => d.reviewers.includes(x))) return "done";
        break;
      case "draft":
      case "ready":
        if (d.draft === (a.kind === "draft")) return "done";
        break;
      case "dequeue":
        if (!d.queued) return "done";
        break;
      case "cancelAuto":
        if (!d.auto) return "done";
        break;
      case "deleteBranch":
        if (d.canPushBack === "deleted") return "done";
        break;
      case "view":
        if (d.files.some((f) => f.path === a.path && (f.viewed === "viewed") === a.viewed))
          return "done";
        break;
    }
    return "unknown";
  }
  async function execute(
    s: ForgeScope,
    a: Edit,
    snapshot: Snapshot,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const { detail: d, refId } = snapshot;
    check(s, a, d);
    await cli.verify(s, signal);
    const current = await gh.inspect(s, a.number, signal);
    if (
      current.item.head !== a.head ||
      current.item.base !== a.base ||
      current.p.id !== d.id ||
      current.repo.id !== d.access.id ||
      current.item.updatedAt !== d.updatedAt ||
      (a.kind === "deleteBranch" &&
        (obj(current.p.headRef).id !== refId ||
          obj(obj(current.p.headRef).target).oid !== a.head ||
          obj(current.p.headRef).branchProtectionRule ||
          obj(current.repo.defaultBranchRef).name === d.headBranch))
    )
      fail("stale_plan");
    const id = key(s, hash(a));
    return once(
      store,
      id,
      () => submit(s, a, snapshot, signal),
      () => reconcile(s, a),
      { repeat: !["comment", "review", "revert"].includes(a.kind) },
    );
  }
  return execute;
}
// A lost reply (including a crash after sending) never causes a second mutation by
// itself. When GitHub answers that nothing changed, `repeat` lets the user's next
// confirmed plan send it again: those actions are tied to one commit or state, so
// doing them twice has no extra effect. A second comment would, so it stays blocked.
export async function once<T extends string>(
  store: Records,
  k: string,
  send: () => Promise<T>,
  read: () => Promise<T>,
  { repeat = false }: { repeat?: boolean } = {},
): Promise<T> {
  const unknown = "unknown" as T;
  let outcome: T | undefined;
  if (store.get("pending", k, flag)) {
    outcome = await read().catch(() => undefined);
    if (outcome === undefined) return unknown;
    if (outcome === unknown && repeat) outcome = undefined;
  }
  if (outcome === undefined) {
    store.put("pending", k, true);
    try {
      outcome = await send();
    } catch (e) {
      if (
        ["rejected", "forbidden", "not_found", "login_required", "rate_limited"].includes(codeOf(e))
      ) {
        store.put("pending", k, null);
        throw e;
      }
      outcome = await read().catch(() => unknown);
    }
  }
  if (outcome !== unknown) store.put("pending", k, null);
  return outcome;
}

import { z } from "zod";

const flag = z.boolean();

type ThreadBatch = Extract<Edit, { kind: "threads" }>;
type ThreadResult = NonNullable<ForgeReceipt["threads"]>[number];

export async function respond(
  cli: Cli,
  store: Records,
  s: ForgeScope,
  a: ThreadBatch,
  d: ForgeDetail,
  signal: AbortSignal,
): Promise<ForgeReceipt> {
  const target = { ...d, repoId: d.access.id };
  const current = discussions(cli, s, target, signal);
  const verify = discussions(cli, s, target);
  const results: ThreadResult[] = [];
  async function update(name: string, input: Record<string, unknown>) {
    const type = `${name.charAt(0).toUpperCase()}${name.slice(1)}Input`;
    const query = `mutation($input:${type}!){${name}(input:$input){clientMutationId}}`;
    const clientMutationId = hash(input);
    const r = obj(
      await cli.api(
        s.repo.host,
        "graphql",
        { query, variables: { input: { ...input, clientMutationId } } },
        "POST",
        signal,
      ),
    );
    if (r.errors || obj(obj(r.data)[name]).clientMutationId !== clientMutationId)
      fail("result_unknown");
    return "done" as const;
  }
  for (const edit of a.edits) {
    const { threadId, body, resolved } = edit;
    const result: ThreadResult = { threadId, outcome: "unchanged", replied: false };
    results.push(result);
    try {
      if (signal.aborted) fail("cancelled");
      const before = await current.one(threadId);
      if (before.version !== edit.version) fail("stale_plan");
      const hasReply = (t: ForgeThread) =>
        t.comments.some(
          (c) =>
            c.author === s.account &&
            c.body === body &&
            !before.comments.some((x) => x.id === c.id),
        );
      if (body) {
        const status = await once(
          store,
          key(s, "reply", a.number, threadId, hash(body)),
          () =>
            update("addPullRequestReviewThreadReply", {
              pullRequestReviewThreadId: threadId,
              body,
            }),
          async () => (hasReply(await verify.one(threadId)) ? "done" : "unknown"),
        );
        if (status !== "done") fail("result_unknown");
        result.replied = true;
      }
      if (resolved !== undefined) {
        // A reply and a resolution must be separate mutations. Do not silence a concurrent reply.
        if (body) {
          const next = await current.one(threadId);
          if (
            !hasReply(next) ||
            next.comments.length !== before.comments.length + 1 ||
            hash(next.comments.slice(0, -1)) !== hash(before.comments) ||
            next.resolved !== before.resolved ||
            next.outdated !== before.outdated ||
            !(resolved ? next.canResolve : next.canReopen)
          )
            fail("stale_plan");
        }
        if (signal.aborted) fail("cancelled");
        const status = await once(
          store,
          key(s, "resolve", a.number, threadId, resolved),
          () => update(resolved ? "resolveReviewThread" : "unresolveReviewThread", { threadId }),
          async () => ((await verify.one(threadId)).resolved === resolved ? "done" : "unknown"),
          { repeat: true },
        );
        if (status !== "done") fail("result_unknown");
        result.resolved = resolved;
      }
      result.outcome = "done";
    } catch (e) {
      result.reason = codeOf(e);
      if (result.reason === "result_unknown" || result.replied) result.outcome = "unknown";
      break;
    }
  }
  const success = results.length === a.edits.length && results.every((x) => x.outcome === "done");
  return { number: a.number, outcome: success ? "done" : "unknown", threads: results };
}
