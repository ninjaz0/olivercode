import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { connection } from "./access.ts";
import { branchName, checkedOid, fail, type Git, type Input, same } from "./process.ts";
import { address, network, networkError } from "./remote.ts";
import { type Host, repository, validAuthor } from "./repo.ts";

type Layer = { number: number; head: string; branch: string };
type Stack = {
  projectDir: string;
  url: string;
  base: string;
  baseBranch: string;
  layers: Layer[];
  githubCli?: string;
};

// A dedicated forge action. Ordinary uploads cannot reach this path. No
// checkout, config, reflog or working branch of the project is used for replay.
export function replaySource(host: Host, git: Git, pins: string) {
  return async (s: Stack, signal: AbortSignal) => {
    const r = await repository(host, git, s.projectDir);
    if (!same(r.root, s.projectDir)) fail("needs_root");
    const to = await address(host, s.url);
    const refs = [{ branch: s.baseBranch, head: s.base }, ...s.layers].map((x) => ({
      name: `refs/heads/${branchName(x.branch)}`,
      oid: checkedOid(x.head),
    }));
    if (s.layers.length < 2 || new Set(refs.map((x) => x.name.toLowerCase())).size !== refs.length)
      fail("invalid_stack");
    const offer =
      to.protocol === "file"
        ? undefined
        : await connection(host, git, to.url, { signal, progress: () => {} }, pins, s.githubCli);
    const author = r.author;
    if (!author || !validAuthor(author.name, author.email)) fail("author_required");
    let used = false;
    return {
      info: offer?.info,
      async apply(
        access: Input<"clone">["access"],
        signal: AbortSignal,
        verify: () => Promise<void>,
      ) {
        if (used || signal.aborted) fail(used ? "stale_plan" : "cancelled");
        used = true;
        if (
          access &&
          (access.planId !== offer?.info.planId || access.version !== offer.info.version)
        )
          fail("stale_plan");
        if (offer?.info.helper && (!access || access.choice === "anonymous"))
          fail("confirmation_required");
        const grant = access && offer?.grant(access.choice);
        const options = () => network(to, { signal, access: grant, progress: () => {} });
        return host.exclusive(s.projectDir, async () => {
          const cwd = await mkdtemp(join(dirname(git.home), "replay-"));
          try {
            await git.run(cwd, ["init", "--quiet", `--template=${git.home}`], { signal });
            await git
              .run(
                cwd,
                [
                  "fetch",
                  "--no-tags",
                  "--no-recurse-submodules",
                  "--",
                  to.url,
                  ...refs.map((x, i) => `${x.name}:refs/remotes/stack/${i}`),
                ],
                options(),
              )
              .catch(networkError);
            for (const [i, ref] of refs.entries()) {
              const actual = await git.text(
                cwd,
                ["rev-parse", "--verify", `refs/remotes/stack/${i}^{commit}`],
                { signal },
              );
              if (actual !== ref.oid) fail("stale_plan");
            }
            let onto = s.base;
            const updates: string[] = [],
              leases: string[] = [];
            for (const [i, layer] of s.layers.entries()) {
              const prior = refs[i] ?? fail("invalid_stack");
              const branch = refs[i + 1] ?? fail("invalid_stack");
              const base = await git.text(cwd, ["merge-base", "--all", prior.oid, layer.head], {
                signal,
                accept: [1],
              });
              if (!base || base.includes("\n") || base === layer.head) fail("invalid_stack");
              if (
                await git.text(cwd, ["rev-list", "--merges", "-1", `${base}..${layer.head}`], {
                  signal,
                })
              )
                fail("invalid_stack");
              // Each layer starts at its own *original* merge base. Using the
              // newly rebased parent here would duplicate the previous layer.
              if (onto !== base) {
                await git.run(
                  cwd,
                  ["checkout", "--detach", "--quiet", "--no-recurse-submodules", layer.head],
                  { signal },
                );
                const result = await git.run(
                  cwd,
                  ["rebase", "--no-autostash", "--onto", onto, base],
                  {
                    signal,
                    timeout: 600000,
                    accept: [1, 128],
                    env: {
                      GIT_COMMITTER_NAME: author.name,
                      GIT_COMMITTER_EMAIL: author.email,
                      GIT_EDITOR: "false",
                    },
                  },
                );
                if (result.code !== 0) fail("replay_conflict");
                onto = checkedOid(await git.text(cwd, ["rev-parse", "HEAD"], { signal }));
              } else onto = layer.head;
              leases.push(`--force-with-lease=${branch.name}:${layer.head}`);
              updates.push(`${onto}:${branch.name}`);
            }
            if ((await repository(host, git, s.projectDir)).stamp !== r.stamp) fail("stale_plan");
            await verify();
            const query = async () =>
              new Map(
                (
                  await git.text(
                    cwd,
                    ["ls-remote", "--refs", "--", to.url, ...refs.map((x) => x.name)],
                    options(),
                  )
                )
                  .split("\n")
                  .map((x) => {
                    const [oid, name] = x.split("\t");
                    return [name, oid];
                  }),
              );
            const before = await query();
            if (refs.some((x) => before.get(x.name) !== x.oid)) fail("stale_plan");
            // Require atomic support. Never downgrade to independent forced pushes.
            try {
              await git.run(
                cwd,
                ["push", "--atomic", "--no-follow-tags", ...leases, "--", to.url, ...updates],
                options(),
              );
            } catch {
              /* A lost reply still needs a read-back. */
            }
            const after = await query().catch(() => undefined);
            return updates.map((x, i) => {
              const [oid, name] = x.split(":");
              const actual = after?.get(name);
              return {
                number: s.layers[i]?.number ?? fail("invalid_stack"),
                outcome:
                  actual === oid
                    ? ("done" as const)
                    : actual === s.layers[i]?.head
                      ? ("unchanged" as const)
                      : ("unknown" as const),
              };
            });
          } finally {
            await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
          }
        });
      },
    };
  };
}
