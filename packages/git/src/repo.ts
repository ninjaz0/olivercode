import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { GitBranch, GitCommit, GitPreferences, GitStatus, Task } from "@olivercode/contracts";
import type { Snapshot } from "@olivercode/snapshots";
import { hookDirectory } from "./hooks.ts";
import { type Machine, machineSettings } from "./machine.ts";
import {
  branchName,
  checkedOid,
  decode,
  digest,
  fail,
  fingerprint,
  type Git,
  type Input,
  identity,
  refName,
  regular,
  same,
  stat,
} from "./process.ts";

export interface Host {
  dataDir?: string;
  machine?: Machine;
  preferences?: (root: string) => GitPreferences;
  author?: () => Repo["author"];
  saveAuthor?: (author: NonNullable<Repo["author"]>) => Promise<void>;
  gitPath: string;
  isTrusted: (root: string) => Promise<boolean>;
  copyOwner: (root: string) => Promise<string | undefined>;
  tasks: () => Promise<Task[]>;
  exclusive: <T>(root: string, work: () => Promise<T>, creating?: boolean) => Promise<T>;
  snapshots: (
    taskId: string,
    workDir: string,
  ) => AsyncIterable<{ before: Snapshot; after: Snapshot; mixed: boolean }>;
  backup: (root: string) => Promise<void>;
  // Available to tests only. No IPC option or repository config can enable file transport.
  testRemoteRoot?: string;
}
export type Repo = {
  root: string;
  key: string;
  readOnly?: Extract<GitStatus, { kind: "git" }>["readOnly"];
  meta: string;
  common: string;
  stamp: string;
  settings: Map<string, string[]>;
  git: Git;
  savedAuthor?: boolean;
  author?: { name: string; email: string };
};
export const get = (r: Repo, key: string) => r.settings.get(key)?.at(-1);
export async function discover(host: Host, workDir: string) {
  if (!(await host.isTrusted(workDir))) fail("untrusted_project");
  await identity(workDir);
  const root = await enclosing(workDir);
  if (root) return { root, allowed: same(workDir, root) || (await host.isTrusted(root)) };
}
export async function enclosing(workDir: string) {
  for (let root = workDir; ; root = dirname(root)) {
    if (await stat(join(root, ".git"))) return root;
    if (root === dirname(root)) break;
  }
}
// Git writes refs and reflogs through its own filesystem APIs. Never let a
// pre-existing link route an update to a different checkout or user file.
async function controlFile(base: string, path: string) {
  const parts = path.split("/");
  let dir = base;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    if (!(await stat(dir))) return;
    await identity(dir);
  }
  const info = await stat(join(base, path));
  if (info && (!info.isFile() || info.nlink !== 1n)) fail("unsafe_path");
}
export async function checkRef(r: Repo, ref: string) {
  refName(ref);
  await Promise.all([
    controlFile(r.common, ref),
    controlFile(r.common, `logs/${ref}`),
    controlFile(r.meta, "logs/HEAD"),
    controlFile(r.meta, "ORIG_HEAD"),
  ]);
}
export async function repository(
  host: Host,
  git: Git,
  workDir: string,
  inspect = false,
): Promise<Repo> {
  const location = await discover(host, workDir);
  if (!location) fail("not_git");
  if (!location.allowed) fail("needs_root");
  const { root } = location;
  let readOnly: Repo["readOnly"];
  let meta = join(root, ".git"),
    common = meta;
  if ((await stat(meta))?.isFile()) {
    const owner = await host.copyOwner(root);
    if (owner && !(await host.isTrusted(owner))) fail("unsupported_checkout");
    const pointer = (await regular(meta, 65536))?.toString().trimEnd();
    if (!pointer?.startsWith("gitdir: ")) fail("unsupported_checkout");
    if (/^[\\/]{2}|[\p{Cc}\p{Bidi_Control}]/u.test(pointer.slice(8))) fail("unsupported_checkout");
    meta = resolve(root, pointer.slice(8));
    common = owner ? join(owner, ".git") : dirname(dirname(meta));
    if (!owner) {
      if (basename(common) !== ".git" || basename(dirname(meta)) !== "worktrees")
        fail("unsupported_checkout");
      readOnly = "external_worktree";
    }
    if (
      !same(dirname(meta), join(common, "worktrees")) ||
      !same(
        resolve(meta, (await regular(join(meta, "commondir")))?.toString().trimEnd() ?? ""),
        common,
      ) ||
      !same(
        resolve(meta, (await regular(join(meta, "gitdir")))?.toString().trimEnd() ?? ""),
        join(root, ".git"),
      )
    )
      fail("unsupported_checkout");
  } else if (await host.copyOwner(root)) fail("unsupported_checkout");
  const ids = [await identity(root), await identity(common), await identity(meta)];
  for (const part of [
    "refs",
    "objects",
    "objects/info",
    "objects/pack",
    "refs/heads",
    "refs/remotes",
    "worktrees",
    "info",
  ]) {
    const folder = join(common, part);
    if (part === "refs" || part === "objects" || (await stat(folder))) {
      const id = await identity(folder);
      if (part === "refs" || part === "objects") ids.push(id);
    }
  }
  await Promise.all([
    controlFile(meta, "HEAD"),
    controlFile(meta, "index"),
    controlFile(common, "packed-refs"),
    controlFile(common, "info/attributes"),
    controlFile(common, "info/exclude"),
  ]);
  for (const part of [
    "objects/info/alternates",
    "objects/info/http-alternates",
    "info/grafts",
    "refs/replace",
    "commondir",
  ]) {
    if (await stat(join(common, part))) fail("unsupported_checkout");
  }
  if (
    (await stat(join(meta, "info", "sparse-checkout"))) ||
    (await stat(join(meta, "config.worktree")))
  )
    readOnly ??= "sparse";
  if ((await stat(join(root, ".gitmodules"))) || (await stat(join(common, "modules"))))
    readOnly ??= "submodules";
  // Parse a bounded copy outside the checkout, without following include directives.
  const config = await regular(join(common, "config"));
  const settings = new Map<string, string[]>();
  const filters = new Map<string, string>();
  const raw =
    config &&
    (await git.text(git.home, ["config", "--no-includes", "--file", "-", "--list", "-z"], {
      input: config,
    }));
  for (const line of raw?.split("\0") ?? []) {
    if (!line) continue;
    const split = line.indexOf("\n");
    const key = split < 0 ? line : line.slice(0, split);
    const value = split < 0 ? "true" : line.slice(split + 1);
    if (/^include(?:if)?\./i.test(key)) {
      readOnly ??= "included_config";
      continue;
    }
    if (/^url\..*\.(?:insteadOf|pushInsteadOf)$/i.test(key)) {
      readOnly ??= "rewrites";
      continue;
    }
    if (
      /^(?:core\.sparsecheckout(?:cone)?|extensions\.(?:worktreeconfig|relativeworktrees)|index\.sparse)$/i.test(
        key,
      )
    ) {
      if (!/^(false|off|no|0)$/i.test(value)) readOnly ??= "sparse";
      continue;
    }
    if (/^filter\.lfs\.(?:required|clean|process|smudge)$/.test(key)) {
      filters.set(key, key.endsWith(".required") ? "false" : "");
      continue;
    }
    if (
      /^(?:include(?:if)?\.|filter\.|url\.|gpg\.|diff\.external$|extensions\.(?!objectformat$)|core\.(?:worktree|attributesfile|excludesfile|sshcommand|alternateRefsCommand|gitproxy|fsmonitorhookversion)|diff\..*\.(?:command|textconv)|merge\..*\.driver|branch\..*\.mergeoptions|submodule\..*\.update)/i.test(
        key,
      ) ||
      (/^core\.(?:bare|sparsecheckout|splitindex|fsmonitor|ignorestat)$/i.test(key) &&
        !/^(false|no|0|off)$/i.test(value))
    )
      fail("unsafe_config");
    settings.set(key, [...(settings.get(key) ?? []), value]);
  }
  if (readOnly && !inspect) fail(readOnly);
  const defaults = await machineSettings(git, host.machine);
  for (const [key, value] of defaults) {
    if (settings.has(key)) defaults.delete(key);
    else settings.set(key, [value]);
  }
  git = git.configured(defaults).configured(filters);
  const name = settings.get("user.name")?.at(-1),
    email = settings.get("user.email")?.at(-1);
  const attributes = fingerprint(await stat(join(common, "info", "attributes")));
  const saved = host.author?.();
  const hasAuthor = !!(name && email && validAuthor(name, email));
  const fallback = !hasAuthor && saved && validAuthor(saved.name, saved.email) ? saved : undefined;
  const stamp = digest([
    fallback,
    [...defaults],
    ids,
    config && digest(config),
    attributes,
    root,
    meta,
  ]);
  const author = hasAuthor && name && email ? { name, email } : fallback;
  return {
    root,
    key: digest([ids, root, meta]),
    meta,
    common,
    git,
    settings,
    stamp,
    author,
    savedAuthor: !!fallback,
    readOnly,
  };
}
export function validAuthor(name: string, email: string) {
  return (
    !!name.trim() &&
    name.length <= 200 &&
    email.length <= 320 &&
    /^[^\s@]+@[^\s@]+$/.test(email) &&
    !/[<>\p{Cc}\p{Bidi_Control}]/u.test(name + email)
  );
}
const hooks = {
  commit: [
    "pre-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "post-index-change",
    "reference-transaction",
  ],
  push: ["pre-push"],
  refs: [
    "reference-transaction",
    "post-index-change",
    "post-checkout",
    "post-merge",
    "pre-merge-commit",
  ],
};
export async function writable(r: Repo, operation: keyof typeof hooks, ownLock = false) {
  for (const path of [
    "MERGE_HEAD",
    "MERGE_AUTOSTASH",
    "REBASE_HEAD",
    "rebase-apply",
    "rebase-merge",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
    "BISECT_START",
    "BISECT_LOG",
    "AUTO_MERGE",
    "SQUASH_MSG",
    "HEAD.lock",
    ...(ownLock ? [] : ["index.lock"]),
  ]) {
    if (await stat(join(r.meta, path))) fail("git_busy");
  }
  for (const key of r.settings.keys()) {
    if (/^hook\./i.test(key)) fail("hooks_required");
    if (
      ((operation === "push" && key === "push.gpgsign") ||
        (operation === "refs" && key === "merge.verifysignatures")) &&
      !/^(false|no|0|off)$/i.test(get(r, key) ?? "")
    )
      fail("signing_required");
  }
  if (
    (await readdir(join(r.common, "objects"), { withFileTypes: true })).some((entry) =>
      entry.isSymbolicLink(),
    )
  )
    fail("unsafe_path");
  const dir = hookDirectory(r);
  if (await stat(dir)) {
    await identity(dir);
    for (const name of hooks[operation]) {
      const script = await stat(join(dir, name));
      if (
        script &&
        (operation === "refs" ||
          ["reference-transaction", "post-index-change"].includes(name) ||
          (process.platform !== "win32" && !(script.mode & 0o111n)))
      )
        fail("hooks_required");
    }
  }
}
export async function refs(r: Repo) {
  const lines = await r.git.text(r.root, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(symref)%00%(HEAD)%00%(worktreepath)%00",
    "refs/heads/",
    "refs/remotes/",
  ]);
  const branches: GitBranch[] = [];
  let main: string | undefined;
  const parts = lines.split("\0");
  for (let i = 0; i + 4 < parts.length; i += 5) {
    const ref = refName((parts[i] ?? "").replace(/^\r?\n/, ""));
    const sym = parts[i + 2];
    if (sym) {
      if (ref === "refs/remotes/origin/HEAD" || (!main && ref.endsWith("/HEAD")))
        main = refName(sym);
      continue;
    }
    const remote = ref.startsWith("refs/remotes/");
    branches.push({
      ref,
      name: ref.replace(/^refs\/(?:heads|remotes)\//, ""),
      oid: checkedOid(parts[i + 1]),
      remote,
      current: parts[i + 3] === "*",
      occupied: !!parts[i + 4] && parts[i + 3] !== "*",
    });
  }
  const candidates = [
    main,
    "refs/remotes/origin/main",
    "refs/heads/main",
    "refs/remotes/origin/master",
    "refs/heads/master",
  ];
  return { branches, main: candidates.find((x) => x && branches.some((b) => b.ref === x)) };
}
export async function branches(r: Repo, { query, offset = 0, limit = 100 }: Input<"branches">) {
  const found = (await refs(r)).branches.filter(
    (b) => !query || b.name.toLowerCase().includes(query.toLowerCase()),
  );
  return { branches: found.slice(offset, offset + limit), more: found.length > offset + limit };
}
export async function current(r: Repo) {
  const pointer = decode((await regular(join(r.meta, "HEAD"), 65536)) ?? fail()).trimEnd();
  const branch = pointer.startsWith("ref: refs/heads/") ? branchName(pointer.slice(16)) : undefined;
  if (!branch) checkedOid(pointer);
  const result = await r.git.run(r.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
    accept: [1],
  });
  if (result.code === 1 && (!branch || (await refs(r)).branches.some((b) => b.current)))
    fail("missing_history");
  return { branch, head: result.code === 1 ? undefined : checkedOid(decode(result.bytes).trim()) };
}
export async function status(
  r: Repo,
  refreshedAt?: number,
): Promise<Extract<GitStatus, { kind: "git" }>> {
  const [info, head, list] = await Promise.all([
    r.git.text(r.root, [
      "status",
      "--porcelain=v2",
      "-z",
      "--no-renames",
      "--untracked-files=normal",
      "--ignore-submodules=all",
      "--branch",
    ]),
    current(r),
    refs(r),
  ]);
  let upstream: string | undefined, ahead: number | undefined, behind: number | undefined;
  let dirty = false,
    conflicted = false;
  for (const row of info.split("\0")) {
    if (row.startsWith("# branch.upstream ")) upstream = row.slice(18);
    if (row.startsWith("# branch.ab ")) {
      const m = row.match(/ \+(\d+) -(\d+)$/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    }
    if (row && !row.startsWith("#")) dirty = true;
    if (row.startsWith("u ")) conflicted = true;
  }
  return {
    kind: "git",
    readOnly: r.readOnly,
    root: r.root,
    ...head,
    upstream,
    ahead,
    behind,
    main: list.main,
    dirty,
    conflicted,
    checkedAt: Date.now(),
    lastCommit: r.git.state?.last(r.key, "commit"),
    refreshedAt,
  };
}
export async function basePoint(r: Repo, head: string, base?: string) {
  const list = await refs(r);
  const named = base ?? list.main;
  const found = list.branches.find((b) => b.ref === named);
  if (!found) fail("choose_base");
  const left = await r.git.text(r.root, ["merge-base", "--all", head, found.oid], { accept: [1] });
  if (left.includes("\n")) fail("ambiguous_base");
  if (!left) fail("unrelated");
  return { base: found.ref, tip: found.oid, left: checkedOid(left) };
}
export async function history(
  r: Repo,
  head: string,
  left: string | undefined,
  limit: number,
  offset = 0,
  ownEmail?: string,
) {
  const output = await r.git.text(r.root, [
    "log",
    "--no-show-signature",
    "--no-notes",
    "-z",
    "--format=%H%x00%an%x00%ae%x00%at%x00%s",
    `--max-count=${limit + 1}`,
    `--skip=${offset}`,
    left ? `${left}..${head}` : head,
    "--",
  ]);
  const rows = output.split("\0");
  const commits: GitCommit[] = [];
  for (let i = 0; i + 4 < rows.length; i += 5) {
    const email = ownEmail ?? r.author?.email;
    commits.push({
      oid: checkedOid(rows[i]),
      author: (rows[i + 1] ?? "").slice(0, 320),
      at: Math.max(0, Number(rows[i + 3]) || 0) * 1000,
      subject: (rows[i + 4] ?? "").slice(0, 500),
      identity: !email ? "unknown" : email === rows[i + 2] ? "mine" : "other",
    });
  }
  return { head, commits: commits.slice(0, limit), more: commits.length > limit };
}
export async function commits(r: Repo, { uniqueTo, offset, limit, head }: Input<"commits">) {
  const tip = await current(r);
  if (head && head !== tip.head) fail("stale_plan");
  if (!tip.head) return { commits: [], more: false };
  const left = uniqueTo ? (await basePoint(r, tip.head, uniqueTo)).tip : undefined;
  return history(r, tip.head, left, limit ?? 100, offset);
}
