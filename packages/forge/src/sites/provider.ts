import { azure } from "./azure.ts";
import { bitbucket } from "./bitbucket.ts";
import { bitbucketDC } from "./bitbucketDC.ts";
import { gitcafe } from "./gitcafe.ts";
import { gitea } from "./gitea.ts";
import { gitlab } from "./gitlab.ts";
import type { Provider, Repo } from "./model.ts";
import { origin } from "./origin.ts";
import { tanstack } from "./tanstack.ts";
export function provider(repo: Repo): Provider {
  switch (repo.site.kind) {
    case "gitea":
      return gitea(repo);
    case "forgejo":
      return gitea(repo);
    case "bitbucket":
      return bitbucket(repo);
    case "bitbucketDC":
      return bitbucketDC(repo);
    case "azure":
      return azure(repo);
    case "gitcafe":
      return gitcafe(repo);
    case "origin":
      return origin(repo);
    case "tanstack":
      return tanstack(repo);
    case "gitlab":
      return gitlab(repo);
  }
}
