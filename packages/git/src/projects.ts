import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { downloadFolders } from "@olivercode/contracts";
import { validPath } from "@olivercode/snapshots";
import { submodules } from "./metadata.ts";
import { branchName, fail, type Git, type Input, identity, same, stat } from "./process.ts";
import { address, network, networkError, type Transfer } from "./remote.ts";
import { enclosing, type Host, repository } from "./repo.ts";

export function checkName(name: string) {
  if (
    !name ||
    name !== name.trim() ||
    name.includes("/") ||
    !validPath(name, "win32") ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(name) ||
    !name.isWellFormed() ||
    name.length > 150 ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)
  )
    fail("invalid_name");
}
const fold = (s: string) => s.normalize("NFC").toLowerCase();
async function check(parent: string, id: string, name: string, empty?: string) {
  if ((await identity(parent)) !== id) fail("folder_changed");
  if (empty) {
    const dest = join(parent, name);
    if ((await identity(dest)) !== empty || (await readdir(dest)).length) fail("folder_changed");
    return;
  }
  if (
    (await readdir(parent)).some((n) => fold(n) === fold(name)) ||
    (await stat(join(parent, name)))
  )
    fail("folder_exists");
}
export async function project(
  host: Host,
  git: Git,
  request: Input<"create"> | Input<"clone">,
  transfer: Transfer,
  branch = "main",
  module?: { commit: string; empty?: string; verify: () => Promise<void> },
  budget = { left: 100 },
  level = 0,
): Promise<{ projectDir: string; git: boolean; skipped?: string[] }> {
  const options = "url" in request ? request : undefined;
  const sparse = [...new Set(options?.sparse)];
  for (const path of sparse)
    if (!validPath(path, "win32") || /[\p{Cc}\p{Bidi_Control}*?[\]\\]|^\s|\s$/u.test(path))
      fail("invalid_sparse");
  const skipped: string[] = [];
  const { parent: selected, name } = request;
  const folders = "url" in request && request.organized ? downloadFolders(request.url) : [];
  const selectedBranch =
    "url" in request && request.branch ? branchName(request.branch) : undefined;
  for (const part of folders) checkName(part);
  const parent = join(selected, ...folders);
  checkName(name);
  const remote = "url" in request ? await address(host, request.url) : undefined;
  const useGit = !!remote || ("git" in request && request.git);
  if (parent.split(sep).some((p) => /^\.git[. ]*$/i.test(p))) fail("unsafe_path");
  const selectedId = await identity(selected);
  const root = await enclosing(selected);
  return host.exclusive(
    root ?? join(parent, name),
    async () => {
      if ((await identity(selected)) !== selectedId) fail("folder_changed");
      await module?.verify();
      let dir = selected;
      for (const part of folders) {
        dir = join(dir, part);
        if (!(await stat(dir))) await mkdir(dir, { mode: 0o700 });
        await identity(dir);
      }
      if ((await enclosing(parent)) !== root) fail("folder_changed");
      const id = await identity(parent);
      await check(parent, id, name, module?.empty);
      const stage = await mkdtemp(join(parent, `.olivercode-${randomUUID()}-`));
      const stamp = await identity(stage);
      const folder = join(stage, "project");
      const destination = join(parent, name);
      let complete = false;
      let owned: string | undefined;
      try {
        if (transfer.signal.aborted) fail("cancelled");
        await mkdir(folder, { mode: 0o700 });
        owned = await identity(folder);
        if (remote) {
          transfer.progress("connecting");
          await git
            .run(
              stage,
              [
                "clone",
                "--progress",
                ...(selectedBranch ? ["--branch", selectedBranch] : []),
                ...(module || sparse.length ? ["--no-checkout"] : []),
                ...(options?.depth ? ["--depth", String(options.depth)] : []),
                ...(sparse.length ? ["--filter=blob:none"] : []),
                "--no-local",
                "--no-recurse-submodules",
                `--template=${git.home}`,
                "--",
                remote.url,
                folder,
              ],
              network(remote, transfer),
            )
            .catch(networkError);
          transfer.progress("checking");
          if (
            selectedBranch &&
            (await git.text(folder, ["symbolic-ref", "-q", "HEAD"], { accept: [1] })) !==
              `refs/heads/${selectedBranch}`
          )
            fail("invalid_branch");
          if (sparse.length) {
            const names = (
              await git.text(folder, ["ls-tree", "-r", "--name-only", "-z", "HEAD"])
            ).split("\0");
            if (sparse.some((path) => !names.some((n) => n === path || n.startsWith(`${path}/`))))
              fail("invalid_sparse");
            const opts = network(remote, transfer);
            const checkout = { ...opts, env: { ...opts.env, GIT_NO_LAZY_FETCH: "0" } };
            const patterns = sparse.map((path) => `/${path}`);
            if (options?.modules && options.modules !== "none") patterns.push("/.gitmodules");
            await git.run(folder, ["sparse-checkout", "set", "--no-cone", "--stdin"], {
              ...checkout,
              input: `${patterns.join("\n")}\n`,
            });
            await git.run(folder, ["read-tree", "-mu", "HEAD"], checkout);
          }
          if (module) {
            if (
              options?.depth &&
              (await git.run(folder, ["cat-file", "-e", module.commit], { accept: [1, 128] }))
                .code !== 0
            )
              await git
                .run(
                  folder,
                  [
                    "fetch",
                    "--no-tags",
                    "--no-recurse-submodules",
                    "--depth",
                    String(options.depth),
                    "--",
                    remote.url,
                    module.commit,
                  ],
                  network(remote, transfer),
                )
                .catch(networkError);
            await git.run(
              folder,
              ["checkout", "--quiet", "--detach", "--no-recurse-submodules", module.commit],
              { signal: transfer.signal },
            );
            if ((await git.text(folder, ["rev-parse", "HEAD"])) !== module.commit)
              fail("stale_plan");
          }
          if (
            (await git.text(folder, ["rev-parse", "--is-inside-work-tree"])) !== "true" ||
            !same(await realpath(join(folder, ".git")), join(folder, ".git"))
          )
            fail("invalid_project");
          if (
            options?.modules &&
            options.modules !== "none" &&
            (await stat(join(folder, ".gitmodules")))
          ) {
            // The outer operation owns this private stage and its lock. Never pass
            // the parent credential or a second host to a repository-supplied URL.
            const isolated: Host = {
              ...host,
              isTrusted: async (dir) => same(dir, folder),
              copyOwner: async () => undefined,
              exclusive: async (_, work) => work(),
            };
            const repo = await repository(isolated, git, folder, true);
            for (const child of await submodules(isolated, repo)) {
              const { url, commit, path, exists } = child.info;
              const to = await address(host, url);
              const allowed =
                remote.protocol === "file"
                  ? to.protocol === "file"
                  : remote.protocol === "https" &&
                    to.protocol === "https" &&
                    new URL(url).origin === new URL(remote.url).origin;
              if (exists || !allowed || level >= 8 || budget.left-- <= 0) {
                skipped.push(path);
                continue;
              }
              try {
                const result = await project(
                  isolated,
                  git,
                  {
                    parent: child.parent,
                    name: child.name,
                    url,
                    actionId: options.actionId,
                    depth: options.moduleDepth,
                    moduleDepth: options.moduleDepth,
                    modules: options.modules === "recursive" ? "recursive" : "none",
                  },
                  { signal: transfer.signal, progress: transfer.progress },
                  undefined,
                  {
                    commit,
                    empty: child.empty,
                    verify: async () => {
                      if ((await identity(folder)) !== owned) fail("folder_changed");
                    },
                  },
                  budget,
                  level + 1,
                );
                for (const missing of result.skipped ?? []) skipped.push(`${path}/${missing}`);
              } catch {
                if (transfer.signal.aborted) fail("cancelled");
                skipped.push(path);
              }
            }
          }
        } else {
          if (useGit)
            await git.run(folder, [
              "init",
              "--quiet",
              `--initial-branch=${branch}`,
              `--template=${git.home}`,
            ]);
        }
        if ((await identity(folder)) !== owned) fail("folder_changed");
        await module?.verify();
        await check(parent, id, name, module?.empty);
        if ((await identity(stage)) !== stamp) fail("folder_changed");
        if (transfer.signal.aborted) fail("cancelled");
        // Same-volume publish. Never remove, merge with or retry into the public path.
        if (module?.empty) await rmdir(destination).catch(() => fail("folder_changed"));
        await rename(folder, destination).catch(async () => {
          if (module?.empty) await mkdir(destination).catch(() => {});
          fail("folder_exists");
        });
        complete = true;
        if ((await identity(destination)) !== owned) fail("folder_changed");
        return {
          projectDir: await realpath(destination),
          git: useGit,
          ...(skipped.length ? { skipped } : {}),
        };
      } finally {
        if (
          (await identity(parent)) === id &&
          (await identity(stage)) === stamp &&
          basename(stage).startsWith(".olivercode-")
        ) {
          if (!complete && owned && (await stat(folder)) && (await identity(folder)) === owned) {
            await rm(folder, { recursive: true, force: true, maxRetries: 3 });
          }
          await rmdir(stage).catch(() => {});
        }
      }
    },
    !module,
  );
}
