import type { GitHubRequest } from "@olivercode/contracts";
import { createIssueService, type IssueOptions } from "./core.ts";
import { providers } from "./providers.ts";
import type { IssueFetch } from "./transport.ts";

export { emptyData, IssueData, type Storage } from "./core.ts";
export type { IssueDriver } from "./driver.ts";
export type { IssueFetch } from "./transport.ts";

export function createIssues({
  send,
  github,
  openSite,
  ...options
}: Omit<IssueOptions, "drivers"> & {
  send: IssueFetch;
  github?: GitHubRequest;
  openSite?: import("./sites.ts").Open;
}) {
  return createIssueService({ ...options, drivers: providers(send, github, openSite) });
}
export { type IssueToolContext, issueTools } from "./tools.ts";
