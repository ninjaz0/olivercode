import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { validPath } from "@olivercode/snapshots";
import { fail, type Git, type Input, identity, same, stat } from "./process.ts";
import { address, network, networkError, type Transfer } from "./remote.ts";
import { enclosing, type Host } from "./repo.ts";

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
async function check(parent: string, id: string, name: string) {
  if ((await identity(parent)) !== id) fail("folder_changed");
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
) {
  const { parent, name } = request;
  checkName(name);
  const remote = "url" in request ? await address(host, request.url) : undefined;
  const useGit = !!remote || ("git" in request && request.git);
  if (parent.split(sep).some((p) => /^\.git[. ]*$/i.test(p))) fail("unsafe_path");
  const id = await identity(parent);
  const root = await enclosing(parent);
  return host.exclusive(
    root ?? join(parent, name),
    async () => {
      if ((await enclosing(parent)) !== root) fail("folder_changed");
      await check(parent, id, name);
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
            (await git.text(folder, ["rev-parse", "--is-inside-work-tree"])) !== "true" ||
            !same(await realpath(join(folder, ".git")), join(folder, ".git"))
          )
            fail("invalid_project");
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
        await check(parent, id, name);
        if ((await identity(stage)) !== stamp) fail("folder_changed");
        if (transfer.signal.aborted) fail("cancelled");
        // Same-volume publish. Never remove, merge with or retry into the public path.
        await rename(folder, destination).catch(() => fail("folder_exists"));
        complete = true;
        if ((await identity(destination)) !== owned) fail("folder_changed");
        return { projectDir: await realpath(destination), git: useGit };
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
    true,
  );
}
