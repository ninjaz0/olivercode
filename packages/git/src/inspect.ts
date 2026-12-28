import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fail, identity, refName, regular, stat } from "./process.ts";
import { get, type Repo } from "./repo.ts";

// Git follows repository includes even with global and system config disabled.
// Supply a private Git directory instead of asking Git to parse them. Never
// enumerate the other worktrees or open a submodule's Git configuration.
export async function inspect<T>(r: Repo, work: (repo: Repo) => Promise<T>) {
  if (!r.readOnly) return work(r);
  const dir = await mkdtemp(join(dirname(r.git.home), "inspect-"));
  try {
    const format = get(r, "extensions.objectformat") ?? "sha1";
    if (!["sha1", "sha256"].includes(format)) fail("unsupported_checkout");
    await r.git.run(dir, ["init", "-q", `--template=${r.git.home}`, `--object-format=${format}`]);
    const meta = join(dir, ".git");
    const copy = async (base: string, path: string, limit?: number) => {
      const bytes = await regular(join(base, path), limit);
      if (bytes) await writeFile(join(meta, path), bytes, { mode: 0o600 });
      return bytes;
    };
    const head = (await copy(r.meta, "HEAD", 65536))?.toString().trimEnd();
    if (!head) fail("missing_history");
    await Promise.all([
      copy(r.meta, "index", 128 * 1024 * 1024),
      copy(r.common, "packed-refs", 32 * 1024 * 1024),
      copy(r.common, "shallow"),
    ]);
    await mkdir(join(meta, "info"), { recursive: true });
    await copy(r.common, "info/attributes");
    await copy(r.common, "info/exclude");
    let count = 0;
    const refs = async (path: string) => {
      if (!(await stat(join(r.common, path)))) return;
      await identity(join(r.common, path));
      await mkdir(join(meta, path), { recursive: true });
      for (const item of await readdir(join(r.common, path), { withFileTypes: true })) {
        if (item.name.endsWith(".lock")) continue;
        if (++count > 100000) fail("too_large");
        const child = refName(`${path}/${item.name}`);
        if (item.isDirectory()) await refs(child);
        else if (item.isFile()) await copy(r.common, child, 65536);
        else fail("unsafe_path");
      }
    };
    await refs("refs/heads");
    await refs("refs/remotes");
    const safe = new Map<string, string>();
    for (const key of [
      "core.ignorecase",
      "core.filemode",
      "core.symlinks",
      "core.eol",
      "core.autocrlf",
    ]) {
      const value = get(r, key);
      if (value && /^(true|false|on|off|0|1|yes|no|input|lf|crlf|native)$/i.test(value))
        safe.set(key, value);
    }
    if (head.startsWith("ref: refs/heads/")) {
      const prefix = `branch.${refName(head.slice(5)).slice(11)}.`;
      const remote = get(r, `${prefix}remote`),
        merge = get(r, `${prefix}merge`);
      if (remote && /^[A-Za-z0-9_-]+$/.test(remote) && merge?.startsWith("refs/heads/")) {
        safe.set(`${prefix}remote`, remote);
        safe.set(`${prefix}merge`, refName(merge));
        safe.set(`remote.${remote}.fetch`, `refs/heads/*:refs/remotes/${remote}/*`);
      }
    }
    const git = r.git.configured(safe).reading({
      GIT_DIR: meta,
      GIT_WORK_TREE: r.root,
      GIT_OBJECT_DIRECTORY: join(r.common, "objects"),
    });
    return await work({ ...r, git, meta });
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 });
  }
}
