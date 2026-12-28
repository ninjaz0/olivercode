import type {
  GitHubOperation,
  GitHubRequest,
  IssueConnect,
  IssueScope,
  IssueSummary,
} from "@olivercode/contracts";
import { z } from "zod";
import { capabilities, fail, type IssueDriver, secureLink, timestamp } from "./driver.ts";
import { site } from "./transport.ts";

const user = z.object({ login: z.string() });
const label = z.object({ name: z.string() });
const issue = z.object({
  number: z.int(),
  title: z.string(),
  user: user.nullish(),
  state: z.string(),
  updated_at: z.string(),
  body: z.string().nullish(),
  assignees: z.array(user),
  labels: z.array(label),
  pull_request: z.unknown().optional(),
  repository_url: z.string().optional(),
});
const options = (items: string[]) => items.map((name) => ({ id: name, name }));
const summary = (scope: IssueScope, x: z.infer<typeof issue>): IssueSummary => ({
  ref: { ...scope, key: String(x.number) },
  title: x.title,
  author: x.user?.login ?? "—",
  updatedAt: timestamp(x.updated_at),
  state: { id: x.state, name: x.state === "open" ? "要做" : "做完了" },
  labels: options(x.labels.map((l) => l.name)),
  assignees: options(x.assignees.map((u) => u.login)),
});
const event = z.object({
  event: z.literal("cross-referenced"),
  source: z.object({
    issue: z.object({ pull_request: z.object({}), html_url: z.string(), title: z.string() }),
  }),
});
export function github(
  input: Extract<IssueConnect, { tracker: "github" }>,
  forge: GitHubRequest,
): IssueDriver {
  const host = site(`https://${input.host}`);
  const { account } = input;
  const [owner, name, extra] = input.repository.split("/");
  if (
    !owner ||
    !name ||
    extra !== undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(owner) ||
    !/^[a-zA-Z0-9_.-]{1,100}$/.test(name) ||
    name === "." ||
    name === ".."
  )
    fail("wrong_scope");
  const repo = input.repository.toLowerCase();
  const scope = { repo: { host, owner, name }, account };
  function send(request: GitHubOperation) {
    return forge(scope, request, AbortSignal.timeout(15000));
  }
  function check(value: IssueScope) {
    if (
      value.host !== host ||
      value.account !== account ||
      value.scope !== repo ||
      value.tracker !== "github"
    )
      fail("wrong_scope");
  }
  function numberOf(key: string) {
    if (!/^[1-9][0-9]{0,14}$/.test(key)) fail("wrong_scope");
    return Number(key);
  }
  function inRepo(row: z.infer<typeof issue>) {
    if (row.repository_url && !row.repository_url.toLowerCase().endsWith(`/repos/${repo}`))
      fail("wrong_scope");
  }
  type Get = Extract<GitHubOperation, { method: "GET" }>;
  async function pages<T>(op: Get, schema: z.ZodType<T>, allowPartial = false) {
    const values: T[] = [];
    for (let page = 1; page <= 30; page++) {
      const chunk = z.array(schema).parse(await send({ ...op, page }));
      values.push(...chunk);
      if (chunk.length < 100) return { values, truncated: false };
    }
    if (!allowPartial) fail("incomplete");
    return { values, truncated: true };
  }
  return {
    async identify() {
      // This is an authenticated probe, not a request to enumerate other identities.
      z.array(issue)
        .parse(await send({ method: "GET", resource: "issues", page: 1, state: "all" }))
        .forEach(inRepo);
      return {
        tracker: "github",
        host,
        account,
        label: account,
        storage: "forge",
        // The forge checks the exact account and repository again for each operation.
        scopes: [{ id: repo, code: repo, name: repo, writable: true }],
        capabilities,
      };
    },
    async list(scope) {
      check(scope);
      const result = await pages({ method: "GET", resource: "issues", state: "all" }, issue, true);
      result.values.forEach(inRepo);
      return {
        issues: result.values.filter((x) => !("pull_request" in x)).map((x) => summary(scope, x)),
        truncated: result.truncated,
      };
    },
    async detail(ref) {
      check(ref);
      const number = numberOf(ref.key);
      const x = issue.parse(await send({ method: "GET", resource: "issue", number }));
      if ("pull_request" in x) fail("pull_request");
      if (x.number !== number) fail("wrong_scope");
      inRepo(x);
      const [comments, timeline] = await Promise.all([
        pages(
          { method: "GET", resource: "comments", number },
          z.object({ id: z.int(), body: z.string(), user: user.nullish() }),
        ),
        pages({ method: "GET", resource: "timeline", number }, z.unknown()).catch(() => ({
          values: [],
          truncated: true,
        })),
      ]);
      const to = x.state === "open" ? "closed" : "open";
      return {
        ...summary(ref, x),
        body: x.body ?? "",
        version: x.updated_at,
        kind: "normal",
        priorities: [],
        actions: [{ id: to, name: to === "open" ? "重新打开" : "做完了", to }],
        comments: comments.values.map((c) => ({
          id: String(c.id),
          body: c.body,
          author: c.user?.login ?? "—",
          authorId: c.user?.login,
          audience: "normal",
        })),
        reacted: [],
        pulls: timeline.values.flatMap((item) => {
          const pr = event.safeParse(item).data?.source.issue;
          return pr && secureLink(pr.html_url) ? [{ title: pr.title, url: pr.html_url }] : [];
        }),
        warnings: timeline.truncated ? ["incomplete"] : [],
      };
    },
    async catalog(scope) {
      check(scope);
      const [labels, members] = await Promise.all([
        pages({ method: "GET", resource: "labels" }, label),
        pages({ method: "GET", resource: "assignees" }, user),
      ]);
      return {
        labels: options(labels.values.map((l) => l.name)),
        assignees: options(members.values.map((u) => u.login)),
        templates: [],
        types: [],
      };
    },
    async write(change) {
      check(change.kind === "create" ? change.scope : change.ref);
      if (change.kind === "react") fail("unsupported");
      if (change.kind === "create") {
        const { title, body = "", labels, assignees } = change;
        const result = await send({
          method: "POST",
          resource: "issues",
          body: { title, body, labels, assignees },
        });
        return { key: String(z.object({ number: z.int().positive() }).parse(result).number) };
      }
      const number = numberOf(change.ref.key);
      if (change.kind === "comment") {
        const data = await send({
          method: "POST",
          resource: "comments",
          number,
          body: { body: change.body },
        });
        return { commentId: String(z.object({ id: z.int() }).parse(data).id) };
      }
      if (change.kind === "transition") {
        const state = change.actionId;
        if (state !== "open" && state !== "closed") fail("invalid_choice");
        await send({ method: "PATCH", resource: "issue", number, body: { state } });
      } else {
        const { title, body, labels, assignees } = change;
        await send({
          method: "PATCH",
          resource: "issue",
          number,
          body: { title, body, labels, assignees },
        });
      }
      return {};
    },
  };
}
