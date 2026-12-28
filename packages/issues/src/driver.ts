import {
  type IssueAccount,
  type IssueCapabilities,
  type IssueCatalog,
  type IssueChange,
  type IssueConnect,
  type IssueConnection,
  type IssueDetail,
  type IssueRef,
  type IssueScope,
  type IssueSummary,
  ServiceError,
} from "@olivercode/contracts";

export type Listing = { issues: IssueSummary[]; truncated: boolean };
export type WriteReceipt = { key?: string; commentId?: string };
export interface IssueDriver {
  identify(): Promise<IssueConnection>;
  list(scope: IssueScope): Promise<Listing>;
  detail(ref: IssueRef): Promise<IssueDetail>;
  catalog(scope: IssueScope): Promise<IssueCatalog>;
  write(change: IssueChange): Promise<WriteReceipt>;
  // Compare the rendered form, not the source spelling of equivalent Markdown.
  format?(body: string): { body: string; warning: boolean };
}
export interface Drivers {
  githubAvailable: boolean;
  open(input: IssueConnect): IssueDriver;
}
export function fail(code: string): never {
  throw new ServiceError(code);
}
export const capabilities: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  transition: true,
  assignees: true,
  labels: true,
  priority: false,
  reactions: [],
};
export function accountOf({ tracker, host, account }: IssueAccount): IssueAccount {
  return { tracker, host, account };
}
export function scopeOf(ref: IssueScope): IssueScope {
  return { ...accountOf(ref), scope: ref.scope };
}
export function same(a: IssueAccount, b: IssueAccount) {
  return a.tracker === b.tracker && a.host === b.host && a.account === b.account;
}
export function resolve(scope: IssueScope, connection: IssueConnection, value: string): IssueRef {
  const code = connection.scopes.find((x) => x.id === scope.scope)?.code ?? fail("wrong_scope");
  let key = value.trim();
  const numeric = scope.tracker !== "linear" && scope.tracker !== "jira";
  if (key.includes("/")) {
    let url: URL;
    try {
      url = new URL(key);
    } catch {
      return fail("wrong_scope");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.host !== scope.host)
      fail("wrong_scope");
    const path = url.pathname.split("/").filter(Boolean);
    if (scope.tracker === "linear") {
      if (!connection.workspace || path[0] !== connection.workspace || path[1] !== "issue")
        fail("wrong_scope");
      key = path[2] ?? "";
    } else {
      const prefix =
        scope.tracker === "gitlab"
          ? `/${scope.scope}/-/issues/`
          : scope.tracker === "azure"
            ? `/${scope.scope.split("/").map(encodeURIComponent).join("/")}/_workitems/edit/`
            : numeric
              ? `/${scope.scope}/issues/`
              : "/browse/";
      if (!url.pathname.toLowerCase().startsWith(prefix.toLowerCase())) fail("wrong_scope");
      key = url.pathname.slice(prefix.length).replace(/\/$/, "");
    }
  }
  if (!numeric && key.startsWith("#")) fail("wrong_scope");
  key = key.toUpperCase().replace(/^#/, "");
  if (!numeric && key.startsWith(`${code}-`)) key = key.slice(code.length + 1);
  if (!/^[1-9][0-9]{0,14}$/.test(key)) fail("wrong_scope");
  return { ...scopeOf(scope), key: numeric ? key : `${code}-${key}` };
}
export function timestamp(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) && time >= 0 ? time : fail("invalid_response");
}
export function secureLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
export function unique<T extends { id: string }>(options: T[]) {
  return [...new Map(options.map((o) => [o.id, o])).values()];
}
