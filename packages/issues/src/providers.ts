import type { GitHubRequest } from "@olivercode/contracts";
import { type Drivers, fail } from "./driver.ts";
import { github } from "./github.ts";
import { jira } from "./jira.ts";
import { linear } from "./linear.ts";
import type { IssueFetch } from "./transport.ts";

export function providers(send: IssueFetch, forge?: GitHubRequest): Drivers {
  return {
    githubAvailable: !!forge,
    open(input) {
      switch (input.tracker) {
        case "github":
          return github(input, forge ?? fail("forge_unavailable"));
        case "linear":
          return linear(input, send);
        case "jira":
          return jira(input, send);
      }
    },
  };
}
