import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import type { ProjectRepository, RepositorySet } from "@olivercode/contracts";
import { z } from "zod";
import { inside, keyForRoot, native, stat, validPath } from "./platform.ts";
import { defaults } from "./scan.ts";
import { identity, Repository, type Worktree } from "./worktree.ts";

export interface Member extends ProjectRepository {
  base?: string;
  directoryId?: string;
  tree?: Worktree;
}
export interface Layout {
  members: Member[];
  omit: string[];
  // Found on disk but not copyable, such as a sparse checkout or one in the middle of a merge.
  skipped?: string[];
  shared: boolean;
}

const workspace = z.object({ folders: z.array(z.object({ path: z.string() })).max(128) });
export async function discoverRepositories(root: string, git: string, details = false) {
  const repositories: ProjectRepository[] = [];
  const suggestions = new Set<string>();
  const visit = async (dir: string, depth: number) => {
    await identity(dir);
    const rows = await readdir(native(dir), { withFileTypes: true });
    const meta = rows.find((e) => e.name.toLowerCase() === ".git");
    if (meta) {
      if (!meta.isDirectory() || meta.isSymbolicLink()) return;
      const path = relative(root, dir).split(sep).join("/");
      const refs = details
        ? await new Repository(git, dir)
            .branches()
            .catch(() => ({ branches: [], unavailable: true }))
        : { branches: [] };
      repositories.push({ root: dir, path, ...refs });
      if (depth > 0) return;
    }
    if (depth === 2) return;
    for (const e of rows) {
      if (
        e.name.startsWith(".") ||
        defaults.has(e.name.toLowerCase()) ||
        !validPath(e.name, "win32")
      )
        continue;
      const child = join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) await visit(child, depth + 1).catch(() => {});
      else if (details && !depth && e.name.endsWith(".code-workspace") && e.isFile()) {
        // Workspace entries are suggestions. Never stat a suggested location before trust.
        try {
          const info = await lstat(child);
          if (info.nlink !== 1 || !info.isFile() || info.size > 262144) continue;
          const data = workspace.parse(JSON.parse(await readFile(child, "utf8")));
          for (const f of data.folders)
            if (f.path && !/[\p{Cc}]/u.test(f.path)) suggestions.add(resolve(root, f.path));
        } catch {
          /* A malformed workspace cannot hide independent repositories. */
        }
      }
    }
  };
  await visit(root, 0);
  return {
    repositories: repositories.sort((a, b) => a.path.localeCompare(b.path)),
    suggestions: [...suggestions],
  };
}
export async function memberOf(
  root: string,
  source: string,
  git: string,
  trusted: (dir: string) => boolean,
  base?: string,
): Promise<Member> {
  const external = !inside(root, source);
  if (external && (!trusted(source) || inside(source, root))) throw new Error("untrusted_project");
  const path = external ? basename(source) : relative(root, source).split(sep).join("/");
  if (!validPath(path, "win32") || (!external && path.split("/").length > 2))
    throw new Error("unsafe_path");
  await identity(source);
  await identity(join(source, ".git"));
  const refs = await new Repository(git, source).branches();
  if ((base && !refs.branches.includes(base)) || (!base && refs.unavailable))
    throw new Error("invalid_base");
  return { root: source, path, external, base, ...refs };
}
export async function layoutFor(
  root: string,
  git: string,
  trusted: (dir: string) => boolean,
  selection?: RepositorySet,
): Promise<Layout | undefined> {
  const { repositories } = await discoverRepositories(root, git, true);
  const nested = repositories.filter((r) => r.path);
  if (!nested.length && !selection) return;
  if (!selection && nested.length > 8) throw new Error("invalid_selection");
  const members: Member[] = [];
  const omit = nested.map((r) => r.path);
  const skipped: string[] = [];
  const found = [];
  // Nobody chose these, so one that cannot be copied is reported instead of failing the task.
  if (!selection)
    for (const r of nested) {
      const usable =
        !r.unavailable &&
        (await new Repository(git, r.root).describe().then(
          (d) => !!d?.commit,
          () => false,
        ));
      if (usable) found.push(r);
      else skipped.push(r.path);
    }
  for (const choice of selection?.selected ?? found) {
    if (keyForRoot(choice.root) === keyForRoot(root)) continue;
    const member = await memberOf(
      root,
      choice.root,
      git,
      trusted,
      "base" in choice ? choice.base : undefined,
    );
    if (!member.external && !nested.some((n) => n.root === member.root))
      throw new Error("invalid_selection");
    if (member.external && (await stat(join(root, member.path)))) throw new Error("folder_exists");
    if (
      members.some(
        (m) => m.path.normalize("NFC").toLowerCase() === member.path.normalize("NFC").toLowerCase(),
      )
    )
      throw new Error("folder_exists");
    members.push(member);
  }
  if (!repositories.some((r) => !r.path) && !members.length) throw new Error("invalid_selection");
  return { members, omit, skipped, shared: selection?.shared ?? true };
}
