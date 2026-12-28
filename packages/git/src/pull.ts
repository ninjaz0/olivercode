import { connection } from "./access.ts";
import { checkedOid, fail, type Git, type Input, same } from "./process.ts";
import { address, isolated, network, networkError, type Transfer } from "./remote.ts";
import { type Host, repository, writable } from "./repo.ts";

type Source = {
  projectDir: string;
  url: string;
  number: number;
  head: string;
  private: boolean;
  githubCli?: string;
};

// Only the forge service can supply an already verified repository and CLI.
// The renderer sees the same one-use permission offer as a normal download.
export function pullSource(host: Host, git: Git, pins: string) {
  return async (source: Source, signal: AbortSignal) => {
    const { projectDir, head, number } = source;
    checkedOid(head);
    if (!Number.isSafeInteger(number) || number <= 0) fail("invalid_selection");
    const repo = await repository(host, git, projectDir);
    if (!same(repo.root, projectDir)) fail("needs_root");
    const to = await address(host, source.url);
    const available = !(
      await git.run(projectDir, ["cat-file", "-e", `${head}^{commit}`], {
        signal,
        accept: [1, 128],
      })
    ).code;
    const offer =
      !available && source.private && to.protocol !== "file"
        ? await connection(
            host,
            git,
            to.url,
            { signal, progress: () => {} },
            pins,
            source.githubCli,
          )
        : undefined;
    let used = false;
    return {
      info: offer?.info,
      async bring(access: Input<"clone">["access"], signal: AbortSignal) {
        if (used || signal.aborted) fail(used ? "stale_plan" : "cancelled");
        used = true;
        if (
          access &&
          (access.planId !== offer?.info.planId || access.version !== offer.info.version)
        )
          fail("stale_plan");
        if (offer?.info.helper && !access) fail("confirmation_required");
        if (available) return;
        await host.exclusive(projectDir, async () => {
          const r = await repository(host, git, projectDir);
          if (r.stamp !== repo.stamp) fail("stale_plan");
          await writable(r, "refs");
          const transfer: Transfer = {
            signal,
            progress: () => {},
            access: access && offer?.grant(access.choice),
          };
          await isolated(r, async (cwd, objects) => {
            const options = network(to, transfer);
            const env = { ...options.env, GIT_OBJECT_DIRECTORY: objects };
            await git
              .run(
                cwd,
                [
                  "fetch",
                  "--no-tags",
                  "--no-recurse-submodules",
                  "--no-auto-maintenance",
                  "--no-write-fetch-head",
                  "--",
                  to.url,
                  `refs/pull/${number}/head:refs/heads/source`,
                ],
                { ...options, env },
              )
              .catch(networkError);
            const actual = await git.text(
              cwd,
              ["rev-parse", "--verify", "refs/heads/source^{commit}"],
              { env, signal },
            );
            if (actual !== head || (await repository(host, git, projectDir)).stamp !== r.stamp)
              fail("stale_plan");
          });
        });
      },
    };
  };
}
