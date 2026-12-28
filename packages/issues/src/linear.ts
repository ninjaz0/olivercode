import type { IssueConnect, IssueOption, IssueScope, IssueSummary } from "@olivercode/contracts";
import { z } from "zod";
import { capabilities, fail, type IssueDriver, secureLink, timestamp, unique } from "./driver.ts";
import { authenticated, type IssueFetch } from "./transport.ts";

const pair = z.object({ id: z.string(), name: z.string() });
const team = pair.extend({ key: z.string() });
const info = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() });
const connection = <T>(schema: z.ZodType<T>) =>
  z.object({ nodes: z.array(schema), pageInfo: info });
const issue = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  updatedAt: z.string(),
  team: z.object({ id: z.string() }),
  state: pair,
  priority: z.int(),
  creator: pair.nullish(),
  assignee: pair.nullish(),
  labels: connection(pair),
});
const fields = `id identifier title description updatedAt team { id } creator { id name }
  state { id name } priority assignee { id name } labels(first:100) { nodes { id name } pageInfo { hasNextPage endCursor } }`;
const reactions = ["👍", "❤️", "🎉", "👀", "🚀"];
const priorities = ["不设", "急", "高", "一般", "不急"].map((name, i) => ({ id: String(i), name }));
function summary(scope: IssueScope, x: z.infer<typeof issue>): IssueSummary {
  if (x.team.id !== scope.scope) fail("wrong_scope");
  return {
    ref: { ...scope, key: x.identifier },
    title: x.title,
    author: x.creator?.name ?? "—",
    updatedAt: timestamp(x.updatedAt),
    state: x.state,
    labels: x.labels.nodes,
    assignees: x.assignee ? [x.assignee] : [],
    priority: priorities[x.priority],
  };
}
export function linear(
  input: Extract<IssueConnect, { tracker: "linear" }>,
  transport: IssueFetch,
): IssueDriver {
  const send = authenticated(input, transport);
  async function graph(query: string, variables: Record<string, unknown> = {}) {
    const result = z
      .object({ data: z.unknown(), errors: z.array(z.unknown()).optional() })
      .parse(await send("/graphql", "POST", { query, variables }));
    if (result.errors?.length) fail("graphql_error");
    return z.record(z.string(), z.unknown()).parse(result.data);
  }
  async function collect<T>(
    schema: z.ZodType<T>,
    load: (after?: string) => Promise<unknown>,
    partial = false,
  ) {
    const values: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 40; i++) {
      const page = connection(schema).parse(await load(cursor));
      values.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return { values, truncated: false };
      if (!page.pageInfo.endCursor || cursor === page.pageInfo.endCursor) fail("incomplete");
      cursor = page.pageInfo.endCursor;
    }
    if (!partial) fail("incomplete");
    return { values, truncated: true };
  }
  const pageInfo = "pageInfo { hasNextPage endCursor }";
  async function nested<T>(
    owner: "team" | "issue",
    id: string,
    field: string,
    schema: z.ZodType<T>,
    select = "id name",
  ) {
    return (
      await collect(schema, async (after) => {
        const query = `query More($id:String!,$after:String){ ${owner}(id:$id){ ${field}(first:100,after:$after){ nodes { ${select} } ${pageInfo} } } }`;
        const parent = await graph(query, { id, after });
        return z.record(z.string(), z.unknown()).parse(parent[owner])[field];
      })
    ).values;
  }
  const labels = async (scope: string): Promise<IssueOption[]> =>
    unique([
      ...(await nested("team", scope, "labels", pair)),
      ...(
        await collect(
          pair,
          async (after) =>
            (
              await graph(
                `query SharedLabels($after:String){ issueLabels(first:100,after:$after,filter:{team:{null:true}}){nodes{id name} ${pageInfo}} }`,
                { after },
              )
            ).issueLabels,
        )
      ).values,
    ]);
  async function mutate(query: string, variables: Record<string, unknown>, key: string) {
    const result = await graph(query, variables);
    return z
      .object({
        success: z.literal(true),
        issue: z.object({ identifier: z.string() }).optional(),
        comment: z.object({ id: z.string() }).optional(),
      })
      .parse(result[key]);
  }
  return {
    async identify() {
      const viewer = pair
        .extend({ organization: pair.extend({ urlKey: z.string() }) })
        .parse(
          (await graph("query Viewer { viewer { id name organization { id name urlKey } } }"))
            .viewer,
        );
      const teams = await collect(
        team,
        async (after) =>
          (
            await graph(
              `query Teams($after:String){teams(first:100,after:$after){nodes{id key name} ${pageInfo}}}`,
              { after },
            )
          ).teams,
      );
      return {
        tracker: "linear",
        host: "linear.app",
        account: JSON.stringify([viewer.organization.id, viewer.id]),
        workspace: viewer.organization.urlKey,
        label: `${viewer.organization.name} · ${viewer.name}`,
        storage: "memory",
        scopes: teams.values.map((t) => ({ id: t.id, name: t.name, code: t.key, writable: true })),
        capabilities: { ...capabilities, priority: true, reactions },
      };
    },
    async list(scope) {
      const result = await collect(
        issue,
        async (after) =>
          (
            await graph(
              `query Issues($team:ID!,$after:String){issues(first:50,after:$after,orderBy:updatedAt,filter:{team:{id:{eq:$team}}}){nodes{${fields}} ${pageInfo}}}`,
              { team: scope.scope, after },
            )
          ).issues,
        true,
      );
      return {
        issues: result.values.map((x) => summary(scope, x)),
        truncated: result.truncated || result.values.some((x) => x.labels.pageInfo.hasNextPage),
      };
    },
    async detail(ref) {
      const data = await graph(`query Detail($id:String!) { issue(id:$id){ ${fields} } }`, {
        id: ref.key,
      });
      const x = issue.parse(data.issue);
      if (x.identifier !== ref.key || x.team.id !== ref.scope) fail("wrong_scope");
      const [workspace, viewer] = z.tuple([z.string(), z.string()]).parse(JSON.parse(ref.account));
      const [comments, states, attachments, feedback] = await Promise.all([
        nested(
          "issue",
          x.id,
          "comments",
          z.object({
            id: z.string(),
            body: z.string(),
            user: pair.nullish(),
            createdAt: z.string(),
          }),
          "id body user {id name} createdAt",
        ),
        nested("team", ref.scope, "states", pair),
        nested(
          "issue",
          x.id,
          "attachments",
          z.object({ title: z.string(), url: z.string() }),
          "title url",
        ).catch(() => undefined),
        graph("query Feedback($id:String!){issue(id:$id){reactions{emoji user{id}}}}", { id: x.id })
          .then(
            (data) =>
              z
                .object({
                  reactions: z.array(
                    z.object({ emoji: z.string(), user: z.object({ id: z.string() }).nullish() }),
                  ),
                })
                .parse(data.issue).reactions,
          )
          .catch(() => undefined),
      ]);
      if (x.labels.pageInfo.hasNextPage)
        x.labels.nodes = await nested("issue", x.id, "labels", pair);
      return {
        ...summary(ref, x),
        body: x.description ?? "",
        version: x.updatedAt,
        kind: "normal",
        priorities,
        reacted: (feedback ?? []).filter((r) => r.user?.id === viewer).map((r) => r.emoji),
        actions: states.map((s) => ({ ...s, to: s.id })),
        comments: comments
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((c) => ({
            id: c.id,
            author: c.user?.name ?? "—",
            authorId: (c.user && JSON.stringify([workspace, c.user.id])) || undefined,
            body: c.body,
            audience: "normal",
          })),
        pulls: (attachments ?? []).filter(
          (a) => secureLink(a.url) && /\/(pull|merge_requests)\/\d+/.test(a.url),
        ),
        warnings: attachments && feedback ? [] : ["incomplete"],
      };
    },
    async catalog(scope) {
      const [available, members] = await Promise.all([
        labels(scope.scope),
        nested("team", scope.scope, "members", pair),
      ]);
      return { labels: available, assignees: members, types: [], templates: [] };
    },
    async write(c) {
      if (c.kind === "comment" || c.kind === "react") {
        const item = z
          .object({
            id: z.string(),
            team: z.object({ id: z.literal(c.ref.scope) }),
            identifier: z.literal(c.ref.key),
          })
          .parse(
            (
              await graph("query Target($id:String!){issue(id:$id){id identifier team{id}}}", {
                id: c.ref.key,
              })
            ).issue,
          );
        if (c.kind === "react") {
          await mutate(
            "mutation React($input:ReactionCreateInput!){reactionCreate(input:$input){success}}",
            { input: { issueId: item.id, emoji: c.reaction } },
            "reactionCreate",
          );
          return {};
        }
        const result = await mutate(
          "mutation Comment($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}",
          { input: { issueId: item.id, body: c.body } },
          "commentCreate",
        );
        return { commentId: result.comment?.id };
      }
      const fields =
        c.kind === "transition"
          ? { stateId: c.actionId }
          : {
              title: c.title,
              description: c.body,
              labelIds: c.labels,
              assigneeId: c.assignees ? (c.assignees[0] ?? null) : undefined,
              priority: c.kind === "edit" && c.priority ? Number(c.priority) : undefined,
            };
      if (c.kind === "create") {
        const result = await mutate(
          "mutation Create($input:IssueCreateInput!){issueCreate(input:$input){success issue{identifier}}}",
          { input: { teamId: c.scope.scope, ...fields } },
          "issueCreate",
        );
        return { key: result.issue?.identifier };
      }
      await mutate(
        "mutation Update($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){success}}",
        { id: c.ref.key, input: fields },
        "issueUpdate",
      );
      return {};
    },
  };
}
