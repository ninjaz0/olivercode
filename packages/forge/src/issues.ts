import {
  ForgeScope,
  GitHubOperation,
  type GitHubRequest,
  ServiceError,
} from "@olivercode/contracts";
import type { Api } from "./cli.ts";
import { codeOf, fail, verifyText } from "./safety.ts";

// Bound to the same trusted gh runner and per-repository account selection as PRs.
// The issues service gets only the returned function, never the unrestricted API.
export function createGitHubRequest(
  verify: (scope: ForgeScope, signal?: AbortSignal) => Promise<void>,
  api: Api,
): GitHubRequest {
  return async (raw, request, signal) => {
    try {
      const scope = ForgeScope.parse(raw);
      const input = GitHubOperation.parse(request);
      verifyText(scope);
      if ("body" in input) verifyText(input.body);
      if (signal?.aborted) fail("cancelled");
      const { owner, host, name } = scope.repo;
      const { resource } = input;
      const path =
        `repos/${owner}/${name}/` +
        ("number" in input
          ? `issues/${input.number}${resource === "issue" ? "" : `/${resource}`}`
          : resource);
      await verify(scope, signal);
      if (signal?.aborted) fail("cancelled");
      if (input.method === "GET") {
        const state = resource === "issues" && "state" in input ? input.state : undefined;
        return await api(
          host,
          `${path}?per_page=100&page=${input.page ?? 1}${resource === "issues" ? `&state=${state ?? "all"}` : ""}`,
          undefined,
          "GET",
          signal,
        );
      }
      try {
        return await api(host, path, input.body, input.method, signal);
      } catch (e) {
        if (
          ["timeout", "cancelled", "offline", "too_large", "invalid_response"].includes(codeOf(e))
        )
          fail("result_unknown");
        throw e;
      }
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      fail();
    }
  };
}
