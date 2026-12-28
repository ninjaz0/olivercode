import type {
  IssueComment,
  IssueConnect,
  IssueDetail,
  IssueScope,
  IssueSummary,
} from "@olivercode/contracts";
import { z } from "zod";
import { fromAdf, toAdf } from "./adf.ts";
import { capabilities, fail, type IssueDriver, timestamp } from "./driver.ts";
import { authenticated, type IssueFetch, site } from "./transport.ts";

const user = z.object({ accountId: z.string(), displayName: z.string() });
const project = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  name: z.string(),
  projectTypeKey: z.string().optional(),
});
const pair = z.object({ id: z.string(), name: z.string() });
const ticket = z.object({
  key: z.string(),
  fields: z.object({
    project,
    summary: z.string(),
    updated: z.string(),
    status: pair,
    issuetype: pair,
    description: z.unknown(),
    labels: z.array(z.string()),
    assignee: user.nullish(),
    reporter: user.nullish(),
  }),
});
const fields = "project,summary,updated,status,issuetype,description,labels,assignee,reporter";
const person = (u: z.infer<typeof user>) => ({ id: u.accountId, name: u.displayName });
const label = (name: string) => ({ id: name, name });
const kindOf = (projectTypeKey?: string) =>
  projectTypeKey === "service_desk"
    ? "service"
    : projectTypeKey === "business" || projectTypeKey === "software"
      ? "normal"
      : "unknown";
const api = "/rest/api/3";
function summary(scope: IssueScope, { key, fields: f }: z.infer<typeof ticket>): IssueSummary {
  if (f.project.key !== scope.scope || !key.startsWith(`${scope.scope}-`)) fail("wrong_scope");
  return {
    ref: { ...scope, key },
    title: f.summary,
    author: f.reporter?.displayName ?? "—",
    updatedAt: timestamp(f.updated),
    state: f.status,
    labels: f.labels.map(label),
    assignees: f.assignee ? [person(f.assignee)] : [],
  };
}
export function jira(
  input: Extract<IssueConnect, { tracker: "jira" }>,
  transport: IssueFetch,
): IssueDriver {
  const host = site(input.site);
  const send = authenticated(input, transport);
  async function pages<T>(path: string, schema: z.ZodType<T>, key = "values") {
    const values: T[] = [];
    for (let page = 0; page < 50; page++) {
      const next = await send(
        `${api}/${path}${path.includes("?") ? "&" : "?"}startAt=${values.length}&maxResults=100`,
      );
      if (Array.isArray(next)) {
        const part = z.array(schema).parse(next);
        values.push(...part);
        if (part.length < 100) return values;
        continue;
      }
      const data = z.record(z.string(), z.unknown()).parse(next);
      const part = z.array(schema).parse(data[key] ?? data.values);
      values.push(...part);
      if (data.isLast === true || (typeof data.total === "number" && data.total <= values.length))
        return values;
      if (!part.length) fail("incomplete");
    }
    return fail("incomplete");
  }
  async function comments(key: string, kind: IssueDetail["kind"]): Promise<IssueComment[]> {
    const comment = z.object({ id: z.string(), author: user.nullish(), body: z.unknown() });
    if (kind === "service") {
      const result: IssueComment[] = [];
      for (let i = 0; i < 50; i++) {
        const data = z
          .object({
            isLastPage: z.boolean(),
            values: z.array(comment.extend({ body: z.string(), public: z.boolean() })),
          })
          .parse(
            await send(
              `/rest/servicedeskapi/request/${key}/comment?start=${result.length}&limit=100`,
            ),
          );
        for (const c of data.values)
          result.push({
            id: c.id,
            body: c.body,
            author: c.author?.displayName ?? "—",
            authorId: c.author?.accountId,
            audience: c.public ? "customer" : "internal",
          });
        if (data.isLastPage) return result;
        if (!data.values.length) break;
      }
      fail("incomplete");
    }
    return (await pages(`issue/${key}/comment?orderBy=created`, comment, "comments")).map((c) => {
      const { body, warning } = fromAdf(c.body);
      return {
        id: c.id,
        author: c.author?.displayName ?? "—",
        authorId: c.author?.accountId,
        body: warning ? JSON.stringify(c.body) : body,
        warning: warning ? "format" : undefined,
        audience: kind === "normal" ? "normal" : undefined,
      };
    });
  }
  return {
    async identify() {
      const me = user.parse(await send(`${api}/myself`));
      const scopes = (await pages("project/search", project)).map((p) => ({
        id: p.key,
        name: p.name,
        code: p.key,
        writable: true,
      }));
      return {
        tracker: "jira",
        host,
        account: me.accountId,
        label: me.displayName,
        storage: "memory",
        scopes,
        capabilities,
      };
    },
    async list(scope) {
      const issues: IssueSummary[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 30; i++) {
        const next: unknown = await send(`${api}/search/jql`, "POST", {
          jql: `project = "${scope.scope}" ORDER BY updated DESC`,
          fields: fields.split(","),
          maxResults: 100,
          nextPageToken: cursor,
        });
        const data = z
          .object({
            issues: z.array(ticket),
            nextPageToken: z.string().optional(),
            isLast: z.boolean().optional(),
          })
          .parse(next);
        issues.push(...data.issues.map((x) => summary(scope, x)));
        if (data.isLast || !data.nextPageToken) return { issues, truncated: data.isLast === false };
        if (cursor === data.nextPageToken) break;
        cursor = data.nextPageToken;
      }
      return { issues, truncated: true };
    },
    async detail(ref) {
      const path = `${api}/issue/${ref.key}`;
      const x = ticket.parse(await send(`${path}?fields=${fields}`));
      if (x.key !== ref.key || x.fields.project.key !== ref.scope) fail("wrong_scope");
      let kind: IssueDetail["kind"] = kindOf(x.fields.project.projectTypeKey);
      if (!x.fields.project.projectTypeKey) {
        const metadata = await send(`${api}/project/${encodeURIComponent(ref.scope)}`)
          .then((raw) => project.safeParse(raw).data)
          .catch(() => undefined);
        if (metadata?.key === ref.scope) kind = kindOf(metadata.projectTypeKey);
      }
      const [actions, discussion] = await Promise.all([
        send(`${path}/transitions`).then((data) =>
          z
            .object({ transitions: z.array(pair.extend({ to: pair })) })
            .parse(data)
            .transitions.map((a) => ({ ...a, to: a.to.id })),
        ),
        comments(ref.key, kind).catch(() => undefined),
      ]);
      const { body, warning } = fromAdf(x.fields.description);
      const warnings: IssueDetail["warnings"] = [];
      if (warning) warnings.push("format");
      if (kind === "unknown") warnings.push("unknown_type");
      if (!discussion) warnings.push("incomplete");
      return {
        ...summary(ref, x),
        body,
        original: warning ? JSON.stringify(x.fields.description) : undefined,
        version: x.fields.updated,
        kind,
        typeName: x.fields.issuetype.name,
        comments: discussion ?? [],
        actions,
        priorities: [],
        reacted: [],
        pulls: [],
        warnings,
      };
    },
    async catalog(scope) {
      const project = encodeURIComponent(scope.scope);
      const [types, labels, assignees] = await Promise.all([
        pages(
          `issue/createmeta/${project}/issuetypes`,
          pair.extend({ subtask: z.boolean() }),
          "issueTypes",
        ),
        pages("label", z.string()),
        pages(`user/assignable/search?project=${project}`, user),
      ]);
      return {
        types: types.filter((x) => !x.subtask).map(({ id, name }) => ({ id, name })),
        labels: labels.map(label),
        assignees: assignees.map(person),
        templates: [],
      };
    },
    format(markdown) {
      const { doc, warning } = toAdf(markdown);
      return { body: fromAdf(doc).body, warning };
    },
    async write(c) {
      if (c.kind === "react") fail("unsupported");
      const path = `${api}/issue${c.kind === "create" ? "" : `/${c.ref.key}`}`;
      if (c.kind === "comment") {
        if (!c.audience) fail("invalid_audience");
        const result =
          c.audience === "normal"
            ? await send(`${path}/comment`, "POST", { body: toAdf(c.body).doc })
            : await send(`/rest/servicedeskapi/request/${c.ref.key}/comment`, "POST", {
                body: c.body,
                public: c.audience === "customer",
              });
        return { commentId: z.object({ id: z.string() }).parse(result).id };
      }
      if (c.kind === "transition") {
        await send(`${path}/transitions`, "POST", { transition: { id: c.actionId } });
        return {};
      }
      const fields = {
        summary: c.title,
        description: c.body === undefined ? undefined : toAdf(c.body).doc,
        labels: c.labels,
        assignee: c.assignees ? (c.assignees[0] ? { accountId: c.assignees[0] } : null) : undefined,
      };
      if (c.kind === "create") {
        const result = await send(path, "POST", {
          fields: { ...fields, project: { key: c.scope.scope }, issuetype: { id: c.typeId } },
        });
        return { key: z.object({ key: z.string() }).parse(result).key };
      }
      await send(path, "PUT", { fields });
      return {};
    },
  };
}
