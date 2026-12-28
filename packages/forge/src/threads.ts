import {
  type ForgeDetail,
  type ForgePull,
  type ForgeScope,
  ForgeThread,
  forgeLines,
} from "@olivercode/contracts";
import { z } from "zod";
import type { Cli } from "./cli.ts";
import { codeOf, fail, hash, masked, redact } from "./safety.ts";

const hide = (s: string) => (s.includes("PRIVATE KEY-----") ? redact(s) : masked(s));
const paging = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() });
const comment = z.object({
  id: z.string(),
  body: z.string(),
  author: z.object({ login: z.string() }).nullish(),
  createdAt: z.string(),
  diffHunk: z.string().nullish(),
});
const comments = z.object({ nodes: z.array(comment), pageInfo: paging });
const row = z.object({
  id: z.string(),
  path: z.string(),
  diffSide: z.enum(["LEFT", "RIGHT"]),
  isOutdated: z.boolean(),
  isResolved: z.boolean(),
  viewerCanResolve: z.boolean(),
  viewerCanUnresolve: z.boolean(),
  line: z.number().nullish(),
  originalLine: z.number().nullish(),
  startLine: z.number().nullish(),
  originalStartLine: z.number().nullish(),
  comments,
});
const response = z.object({
  viewer: z.object({ login: z.string() }),
  repository: z.object({
    id: z.string(),
    nameWithOwner: z.string(),
    isArchived: z.boolean(),
    pullRequest: z.object({
      id: z.string(),
      headRefOid: z.string(),
      baseRefOid: z.string(),
      viewerCanComment: z.boolean(),
      reviewThreads: z.unknown().optional(),
    }),
  }),
  node: z.unknown().optional(),
});
const fields = `id path diffSide isOutdated isResolved line originalLine startLine originalStartLine viewerCanResolve viewerCanUnresolve`;
const messages = `nodes{id body author{login} createdAt diffHunk} pageInfo{hasNextPage endCursor}`;
const page = z.object({ nodes: z.array(z.unknown()), pageInfo: paging });
type Identity = Pick<ForgePull, "id" | "head" | "base" | "number"> & { repoId: string };
const recoverable = (e: unknown) =>
  ["unsupported", "forbidden", "rejected", "too_large", "invalid_response", "not_found"].includes(
    codeOf(e),
  ) || e instanceof z.ZodError;

// Some hosts omit the comment hunk. Only borrow lines from a verified
// current patch, never from new code that happens to occupy an old line.
export function fillContexts({ files, threads }: ForgeDetail) {
  const missing = threads.filter((t) => !t.context && !t.outdated && t.line !== undefined);
  if (!missing.length) return;
  for (const { path, oldPath, patch } of files) {
    if (!patch || patch.includes("PRIVATE KEY-----")) continue;
    const matches = missing.filter(
      (t) => t.path === path || (t.side === "LEFT" && t.path === oldPath),
    );
    if (!matches.length) continue;
    const rows = forgeLines(patch);
    for (const t of matches) {
      const i = rows.findIndex((row) => (t.side === "LEFT" ? row.before : row.after) === t.line);
      if (i < 0) continue;
      t.context = hide(
        rows
          .slice(Math.max(0, i - 4), i + 1)
          .map((r) => r.text)
          .join("\n"),
      ).slice(-3000);
    }
  }
}

export function discussions(cli: Cli, s: ForgeScope, pull: Identity, signal?: AbortSignal) {
  const { host, owner, name } = s.repo;
  async function query(after?: string, threadId?: string) {
    const selection = threadId
      ? ""
      : `reviewThreads(first:25,after:$after){nodes{${fields} comments(first:10){${messages}}} pageInfo{hasNextPage endCursor}}`;
    const node = threadId
      ? `node(id:$threadId){... on PullRequestReviewThread{${fields} comments(first:50,after:$after){${messages}}}}`
      : "";
    const query = `query($owner:String!,$name:String!,$number:Int!,$after:String${threadId ? ",$threadId:ID!" : ""}){
 viewer{login} repository(owner:$owner,name:$name){id nameWithOwner isArchived pullRequest(number:$number){id headRefOid baseRefOid viewerCanComment ${selection}}} ${node}}`;
    const raw = await cli.api(
      host,
      "graphql",
      { query, variables: { owner, name, number: pull.number, after, threadId } },
      "POST",
      signal,
    );
    const result = z.object({ data: z.unknown(), errors: z.unknown().optional() }).parse(raw);
    if (result.errors) fail("unsupported");
    const { viewer, repository: r, node: value } = response.parse(result.data);
    if (viewer.login !== s.account) fail("account_mismatch");
    const p = r.pullRequest;
    if (
      r.id !== pull.repoId ||
      r.nameWithOwner.toLowerCase() !== `${owner}/${name}`.toLowerCase() ||
      p.id !== pull.id ||
      p.headRefOid !== pull.head ||
      p.baseRefOid !== pull.base
    )
      fail("stale_plan");
    return {
      value: threadId ? value : p.reviewThreads,
      archived: r.isArchived,
      reply: p.viewerCanComment && !r.isArchived,
    };
  }
  async function collect(raw: unknown, rights: { archived: boolean; reply: boolean }) {
    const { comments: initial, ...t } = row.parse(raw);
    const list = initial.nodes;
    let info = initial.pageInfo;
    const seen = new Set<string>();
    while (info.hasNextPage && info.endCursor && !seen.has(info.endCursor) && list.length < 500) {
      seen.add(info.endCursor);
      try {
        const result = await query(info.endCursor, t.id);
        const { comments: part, ...current } = row.parse(result.value);
        if (
          hash(t) !== hash(current) ||
          rights.reply !== result.reply ||
          rights.archived !== result.archived
        )
          fail("stale_plan");
        list.push(...part.nodes);
        info = part.pageInfo;
      } catch (e) {
        if (!recoverable(e)) throw e;
        break;
      }
    }
    const incomplete =
      info.hasNextPage || !list.length || new Set(list.map((x) => x.id)).size !== list.length;
    const old = t.isOutdated || t.line == null;
    return ForgeThread.parse({
      id: t.id,
      path: t.path,
      side: t.diffSide,
      line: (old ? (t.originalLine ?? t.line) : t.line) ?? undefined,
      startLine: (old ? (t.originalStartLine ?? t.startLine) : t.startLine) ?? undefined,
      outdated: t.isOutdated,
      resolved: t.isResolved,
      canResolve: t.viewerCanResolve && !rights.archived,
      canReopen: t.viewerCanUnresolve && !rights.archived,
      canReply: rights.reply,
      incomplete,
      version: hash([t, rights.reply, rights.archived, list.map(({ diffHunk: _, ...c }) => c)]),
      context: hide(list[0]?.diffHunk ?? "")
        .split("\n")
        .slice(-6)
        .join("\n")
        .slice(-3000),
      comments: list.map((c) => ({
        id: c.id,
        body: hide(c.body),
        author: c.author?.login || "ghost",
        at: Date.parse(c.createdAt) || 0,
      })),
    });
  }
  async function all() {
    const threads: ForgeThread[] = [];
    let incomplete = false,
      after: string | undefined,
      bytes = 0;
    const ids = new Set<string>(),
      seen = new Set<string>();
    try {
      do {
        const result = await query(after);
        const data = page.parse(result.value);
        for (const raw of data.nodes) {
          try {
            const t = await collect(raw, result);
            if (ids.has(t.id)) {
              incomplete = true;
              continue;
            }
            ids.add(t.id);
            threads.push(t);
            incomplete ||= t.incomplete;
            bytes += Buffer.byteLength(JSON.stringify(t));
            if (bytes > 4 * 1024 * 1024) return { threads, incomplete: true };
          } catch (e) {
            if (!recoverable(e)) throw e;
            incomplete = true;
          }
        }
        if (!data.pageInfo.hasNextPage) break;
        after = data.pageInfo.endCursor ?? undefined;
        if (!after || seen.has(after) || threads.length >= 500) {
          incomplete = true;
          break;
        }
        seen.add(after);
      } while (after);
    } catch (e) {
      if (!recoverable(e)) throw e;
      incomplete = true;
    }
    return { threads, incomplete };
  }
  // IDs come exclusively from a just re-read PR, never directly from the caller.
  async function one(id: string) {
    const r = await query(undefined, id);
    const t = await collect(r.value, r);
    if (t.id !== id || t.incomplete) fail("stale_plan");
    return t;
  }
  return { all, one };
}
