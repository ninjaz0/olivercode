import type {
  ForgeSite,
  IssueConnect,
  IssueDetail,
  IssueRef,
  IssueScope,
  IssueSummary,
} from "@olivercode/contracts";
import { capabilities, fail, type IssueDriver } from "./driver.ts";

type Client = (path: string, body?: unknown, method?: string, type?: string) => Promise<unknown>;
export type Open = (id: string) => Promise<{ site: ForgeSite; request: Client }>;
type Row = Record<string, unknown>;
const row = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const rows = (v: unknown) => (Array.isArray(v) ? v.map(row) : []);
const text = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : "");
const id = (v: unknown) => text(v) || fail("invalid_response");
const key = (v: unknown) => (/^[1-9]\d{0,14}$/.test(text(v)) ? text(v) : fail("invalid_response"));
const actor = (v: unknown) =>
  text(row(v).displayName ?? row(v).username ?? row(v).login ?? row(v).name ?? v) || "—";
const enc = encodeURIComponent;
export function siteIssues(
  input: Extract<IssueConnect, { siteId: string }>,
  open: Open,
): IssueDriver {
  const { tracker, siteId: account } = input;
  const azure = tracker === "azure",
    gl = tracker === "gitlab";
  async function session(scope?: IssueScope) {
    const { site, request: c } = await open(account);
    const { repo } = site;
    const host = new URL(repo.site.origin).host;
    const code = azure ? repo.owner : `${repo.owner}/${repo.name}`;
    if (
      repo.site.kind !== tracker ||
      repo.site.id !== account ||
      (scope &&
        (scope.tracker !== tracker ||
          scope.account !== account ||
          scope.host !== host ||
          scope.scope !== code))
    )
      fail("wrong_scope");
    const root = azure
      ? `/${enc(repo.owner.split("/")[1] ?? fail("wrong_scope"))}/_apis/wit`
      : gl
        ? `/projects/${enc(code)}/issues`
        : `/repos/${enc(repo.owner)}/${enc(repo.name)}/issues`;
    return { site, c, code, host, root };
  }
  function summary(scope: IssueScope, p: Row): IssueSummary {
    const f = row(p.fields);
    const state = azure ? id(f["System.State"]) : id(p.state);
    const title = id(azure ? f["System.Title"] : p.title);
    const labels = azure
      ? text(f["System.Tags"])
          .split(";")
          .map((s) => s.trim())
      : Array.isArray(p.labels)
        ? p.labels.map((x) => text(row(x).name ?? x))
        : [];
    const assigned = azure ? [f["System.AssignedTo"]] : rows(p.assignees);
    const { tracker, host, account, scope: project } = scope;
    return {
      ref: {
        tracker,
        host,
        account,
        scope: project,
        key: key(azure ? p.id : gl ? p.iid : p.number),
      },
      title,
      author: actor(azure ? f["System.CreatedBy"] : (p.author ?? p.user)),
      updatedAt: Date.parse(text(azure ? f["System.ChangedDate"] : p.updated_at)) || 0,
      state: { id: state, name: state },
      labels: labels.filter(Boolean).map((name) => ({ id: name, name })),
      assignees: assigned
        .filter(Boolean)
        .map((x) => ({ id: text(row(x).id) || actor(x), name: actor(x) })),
    };
  }
  async function detail(ref: IssueRef): Promise<IssueDetail> {
    const { c, root, code } = await session(ref);
    const url = root + (azure ? "/workitems/" : "/") + key(ref.key);
    const p = row(await c(url + (azure ? "?api-version=7.1" : "")));
    if (p.pull_request) fail("wrong_scope");
    const f = row(p.fields);
    if (azure && text(f["System.TeamProject"]).toLowerCase() !== code.split("/")[1]?.toLowerCase())
      fail("wrong_scope");
    const ticket = summary(ref, p);
    if (ticket.ref.key !== ref.key) fail("wrong_scope");
    const raw = await c(
      url +
        (azure
          ? "/comments?api-version=7.1-preview.4&$top=100"
          : gl
            ? "/notes?per_page=100"
            : "/comments?limit=100"),
    );
    const comments = rows(azure ? row(raw).comments : raw)
      .filter((x) => !x.system && !x.isDeleted)
      .map((x) => ({
        id: id(x.id),
        author: actor(x.author ?? x.user ?? x.createdBy),
        body: text(azure ? x.text : x.body),
        audience: "normal" as const,
      }));
    const next = ticket.state.id === "closed" ? (gl ? "opened" : "open") : "closed";
    return {
      ...ticket,
      body: text(azure ? f["System.Description"] : gl ? p.description : p.body),
      version: id(p.rev ?? p.updated_at ?? p.id),
      comments,
      actions: azure ? [] : [{ id: next, name: next === "closed" ? "关闭" : "重新打开", to: next }],
      priorities: [],
      kind: "normal",
      pulls: [],
      reacted: [],
      warnings: comments.length >= 100 ? ["incomplete"] : [],
    };
  }
  return {
    async identify() {
      const { site, host, code } = await session();
      return {
        tracker,
        host,
        account,
        label: `${site.account} · ${code}`,
        storage: "forge",
        scopes: [{ id: code, code, name: code, writable: site.issues }],
        capabilities: {
          ...capabilities,
          create: !azure,
          edit: !azure,
          transition: !azure,
          labels: false,
          assignees: false,
        },
      };
    },
    async list(scope) {
      const { c, root } = await session(scope);
      if (azure) {
        const result = row(
          await c(`${root}/wiql?api-version=7.1&$top=100`, {
            query:
              "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.ChangedDate] DESC",
          }),
        );
        const ids = rows(result.workItems).map((x) => key(x.id));
        if (!ids.length) return { issues: [], truncated: false };
        const items = rows(
          row(await c(`${root}/workitems?api-version=7.1&ids=${ids.join(",")}`)).value,
        );
        if (
          items.some(
            (p) =>
              !ids.includes(key(p.id)) ||
              text(row(p.fields)["System.TeamProject"]).toLowerCase() !==
                scope.scope.split("/")[1]?.toLowerCase(),
          )
        )
          fail("wrong_scope");
        return { issues: items.map((p) => summary(scope, p)), truncated: ids.length === 100 };
      }
      const items = rows(
        await c(
          root +
            (gl
              ? "?scope=all&state=all&order_by=updated_at&per_page=100"
              : "?type=issues&state=all&limit=100"),
        ),
      );
      return {
        issues: items.filter((p) => !p.pull_request).map((p) => summary(scope, p)),
        truncated: items.length >= 100,
      };
    },
    detail,
    async catalog() {
      return { labels: [], assignees: [], types: [], templates: [] };
    },
    async write(change) {
      const { site, root, c } = await session(change.kind === "create" ? change.scope : change.ref);
      if (!site.issues) fail("read_only");
      const url =
        change.kind === "create"
          ? root
          : root + (azure ? "/workitems/" : "/") + key(change.ref.key);
      if (change.kind === "comment") {
        const out = row(
          await c(
            url + (azure ? "/comments?api-version=7.1-preview.4" : gl ? "/notes" : "/comments"),
            azure ? { text: change.body } : { body: change.body },
          ),
        );
        return { commentId: id(out.id) };
      }
      if (azure || change.kind === "react") fail("read_only");
      const body =
        change.kind === "transition"
          ? gl
            ? { state_event: change.actionId === "closed" ? "close" : "reopen" }
            : { state: change.actionId }
          : { title: change.title, [gl ? "description" : "body"]: change.body };
      const data = row(
        await c(url, body, change.kind === "create" ? "POST" : gl ? "PUT" : "PATCH"),
      );
      return { key: key(gl ? data.iid : data.number) };
    },
  };
}
