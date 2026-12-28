import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, open, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { GitCommitPlan, GitPick } from "@olivercode/contracts";
import type { Snapshot } from "@olivercode/snapshots";
import { type Blob, blob, content, diff, disk, fileStat } from "./changes.ts";
import { attributeFilters, isPointer, pointer } from "./filters.ts";
import { approve, hookList, needsSigning, runHook, sign } from "./hooks.ts";
import {
  checkedOid,
  checkPath,
  digest,
  fail,
  fingerprint,
  type Input,
  regular,
  same,
  stat,
  windows,
} from "./process.ts";
import type { Transfer } from "./remote.ts";
import { checkRef, current, get, type Host, type Repo, validAuthor, writable } from "./repo.ts";

type FileInfo = GitCommitPlan["files"][number];
type Candidate = { file: FileInfo; before?: Blob; picked?: Blob; stamp: string; work?: Blob };
const matches = (a?: Blob, b?: Blob) => a?.oid === b?.oid && a?.mode === b?.mode;
const hash = (bytes: Buffer) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

// --eol opens worktree files. Limit it to changed, tracked candidates, in
// batches small enough for the Windows command line, even when names need quoting.
async function* changedEndings(r: Repo, files: Candidate[]) {
  let batch: string[] = [];
  let size = 0;
  async function scan(paths: string[]) {
    return (await r.git.text(r.root, ["ls-files", "--eol", "-z", "--", ...paths])).split("\0");
  }
  for (const entry of files) {
    if (!entry.before || !entry.work || entry.file.filter || entry.work.mode === "120000") continue;
    const path = entry.file.path;
    const cost = path.length * 2 + 3;
    if (batch.length && size + cost > 20000) {
      yield* await scan(batch);
      batch = [];
      size = 0;
    }
    batch.push(path);
    size += cost;
  }
  if (batch.length) yield* await scan(batch);
}

async function inventory(r: Repo) {
  const output = await r.git.text(r.root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=all",
  ]);
  const items = new Map<string, Candidate>();
  for (const row of output.split("\0")) {
    if (!row) continue;
    if (row.startsWith("u ")) fail("git_busy");
    const untracked = row.startsWith("? ");
    const [, xy, sub, old, index, work, base, selected, ...tail] = row.split(" ");
    if (!untracked && (!row.startsWith("1 ") || sub !== "N...")) fail("unsupported_checkout");
    const path = checkPath(untracked ? row.slice(2) : tail.join(" "));
    if (untracked && items.has(path)) {
      const entry = items.get(path);
      if (entry) {
        entry.file.working = true;
        entry.file.kind = "modified";
      }
      continue;
    }
    const before = untracked ? undefined : blob(old, base);
    const picked = untracked ? undefined : blob(index, selected);
    items.set(path, {
      file: {
        path,
        origin: "unknown",
        picked: !untracked && xy?.[0] !== ".",
        working: untracked || xy?.[1] !== ".",
        kind: !before ? "added" : work === "000000" ? "deleted" : "modified",
      },
      before,
      picked,
      stamp: "",
    });
    if (items.size > 10000) fail("too_many_files");
  }
  const filters = await attributeFilters(r, [...items.keys()]);
  const files = [...items.values()];
  let total = 0n;
  const fold = new Set<string>();
  for (let i = 0; i < files.length; i += 16)
    await Promise.all(
      files.slice(i, i + 16).map(async (entry) => {
        const path = entry.file.path;
        entry.file.filter = filters.get(path);
        const key = path.normalize("NFC").toLowerCase();
        if (fold.has(key)) fail("case_conflict");
        fold.add(key);
        const s = await fileStat(r.root, path);
        entry.stamp = fingerprint(s);
        if (!s || (s.isDirectory() && entry.file.kind === "deleted")) return;
        if (s.isSymbolicLink() && windows) fail("unsafe_path");
        if (s.size > 16 * 1024 * 1024) return;
        total += s.size;
        if (total > 512n * 1024n * 1024n) fail("too_large");
        const data = await disk(r.root, path, entry.stamp);
        if (data)
          entry.work = {
            oid: hash(data),
            mode: s.isSymbolicLink()
              ? "120000"
              : windows || get(r, "core.filemode") === "false"
                ? (entry.picked?.mode ?? entry.before?.mode ?? "100644")
                : s.mode & 0o100n
                  ? "100755"
                  : "100644",
          };
      }),
    );
  if (items.size && !r.settings.has("core.autocrlf") && !r.settings.has("core.eol")) {
    for await (const row of changedEndings(r, files)) {
      const tab = row.indexOf("\t");
      if (tab < 0) continue;
      const fields = /^i\/(\S*)\s+w\/(lf|crlf)\s+attr\/\s*$/.exec(row.slice(0, tab));
      const entry = items.get(row.slice(tab + 1));
      if (!fields || !entry?.before) continue;
      let original = fields[1];
      if (entry.file.picked) {
        const bytes = await content(r, entry.before);
        if (!bytes || bytes.includes(0)) continue;
        const text = bytes.toString("latin1");
        original =
          /\r\n/.test(text) && !/(?<!\r)\n|\r(?!\n)/.test(text)
            ? "crlf"
            : text.includes("\n") && !text.includes("\r")
              ? "lf"
              : undefined;
      }
      if ((original === "lf" || original === "crlf") && original !== fields[2]) {
        // Never treat different index and worktree versions as interchangeable,
        // even if Git's cached status reported only a staged edit.
        if (entry.file.picked && !matches(entry.picked, entry.work)) entry.file.working = true;
        entry.file.keepEndings = original === "lf" ? "LF" : "CRLF";
      }
    }
  }
  return items;
}
function snapshotFiles(s: Snapshot) {
  const map = new Map(s.files.map((f) => [f.path, f]));
  const skips = new Set(s.skipped.map((f) => f.path));
  return (path: string) => {
    const parts = path.split("/");
    if (skips.has(".") || parts.some((_, i) => skips.has(parts.slice(0, i + 1).join("/"))))
      return null;
    return map.get(path);
  };
}
// Only an unbroken sequence from the committed blob through all kept turns
// to the current bytes can be preselected. Skipped/mixed edits stay unchecked.
async function classify(
  host: Host,
  request: Input<"commitPlan">,
  r: Repo,
  items: Map<string, Candidate>,
) {
  if (!request.taskId || !same(request.workDir, r.root) || !items.size) return;
  const state = new Map<
    string,
    { first?: Blob; last?: Blob; changed: boolean; uncertain: boolean }
  >();
  for await (const turn of host.snapshots(request.taskId, request.workDir)) {
    const before = snapshotFiles(turn.before),
      after = snapshotFiles(turn.after);
    for (const path of items.keys()) {
      const a = before(path),
        b = after(path);
      const history = state.get(path);
      state.set(path, {
        first: history ? history.first : (a ?? undefined),
        last: b ?? undefined,
        changed: !!history?.changed || !matches(a ?? undefined, b ?? undefined),
        uncertain:
          turn.mixed ||
          !!history?.uncertain ||
          a === null ||
          b === null ||
          (!!history && !matches(history.last, a ?? undefined)),
      });
    }
  }
  for (const [path, item] of items) {
    const s = state.get(path);
    if (
      !s ||
      s.uncertain ||
      (item.stamp !== "-" && !item.work) ||
      !matches(s.last, item.work) ||
      (item.file.working && item.file.picked)
    )
      continue;
    if (item.file.filter) continue;
    if (s.changed && matches(s.first, item.before)) item.file.origin = "task";
    else if (!s.changed && !matches(s.first, item.before)) item.file.origin = "previous";
  }
}
// A porcelain status code alone cannot detect a script editing a file
// that already had unsaved changes.
export async function workingVersion(r: Repo) {
  return digest([...(await inventory(r))]);
}
async function indexState(r: Repo) {
  const bytes = await regular(join(r.meta, "index"), 128 * 1024 * 1024);
  return { bytes, hash: bytes ? digest(bytes) : "-" };
}
export async function commitPlan(host: Host, r: Repo, request: Input<"commitPlan">) {
  await writable(r, "commit");
  const { branch, head } = await current(r);
  if (!branch) fail("detached");
  await checkRef(r, `refs/heads/${branch}`);
  const index = await indexState(r);
  const items = await inventory(r);
  // A missing snapshot anywhere invalidates the entire attribution chain.
  await classify(host, request, r, items).catch(() => {
    for (const item of items.values()) item.file.origin = "unknown";
  });
  const hooks = await hookList(r, "commit");
  const lfs = typeof host.machine?.lfs === "string" ? host.machine.lfs : host.machine?.lfs?.[0];
  const version = digest([r.stamp, branch, head, index.hash, [...items], hooks, lfs]);
  const info: GitCommitPlan = {
    root: r.root,
    planId: randomUUID(),
    version,
    branch,
    head,
    author: r.author,
    savedAuthor: r.savedAuthor,
    hooks,
    signing: needsSigning(r),
    lfs,
    files: [...items.values()].map((f) => f.file),
  };
  return {
    info,
    items,
    request,
    indexHash: index.hash,
    repoStamp: r.stamp,
    previews: new Map<string, Blob>(),
  };
}
type Plan = Awaited<ReturnType<typeof commitPlan>>;
function selected(plan: Plan, pick: GitPick) {
  const item = plan.items.get(pick.path);
  if (pick.useDiskEndings && (!item?.file.keepEndings || pick.version !== "whole"))
    fail("invalid_selection");
  if (!item || (pick.version === "picked" && !item.file.picked)) fail("invalid_selection");
  return item;
}
async function forCommit(
  r: Repo,
  pick: GitPick,
  entry: Candidate,
  env?: NodeJS.ProcessEnv,
  clean?: Parameters<typeof pointer>[3],
) {
  const filter = entry.file.filter;
  if (pick.version === "picked") {
    if (filter && entry.picked) {
      if (filter !== "lfs") fail("filter_required");
      const data = await content(r, entry.picked);
      if (!data || !isPointer(data)) fail("lfs_failed");
    }
    return entry.picked;
  }
  if (entry.stamp === "-") {
    if (await fileStat(r.root, pick.path)) fail("stale_plan");
    return;
  }
  if (filter) {
    if (filter !== "lfs") fail("filter_required");
    if (!env && !clean) fail("lfs_required");
    const input = await pointer(r, pick.path, entry.stamp, clean);
    const mode = entry.work?.mode ?? entry.before?.mode ?? "100644";
    return {
      mode,
      oid: checkedOid(
        await r.git.text(r.root, ["hash-object", "-w", "--no-filters", "--stdin"], { input, env }),
      ),
    };
  }
  if (!entry.work) {
    if (entry.file.kind === "deleted" && (await fileStat(r.root, pick.path))?.isDirectory()) return;
    fail("too_large");
  }
  let input = await disk(r.root, pick.path, entry.stamp);
  if (!input || hash(input) !== entry.work.oid) fail("stale_plan");
  if (entry.file.keepEndings && !pick.useDiskEndings) {
    const eol = entry.file.keepEndings === "LF" ? "\n" : "\r\n";
    input = Buffer.from(input.toString("latin1").replace(/\r?\n/g, eol), "latin1");
  }
  const mode = entry.work.mode;
  const value = await r.git.text(
    r.root,
    ["hash-object", "-w", mode === "120000" ? "--no-filters" : `--path=${pick.path}`, "--stdin"],
    { input, env },
  );
  return { mode, oid: checkedOid(value) };
}
export async function preview(r: Repo, plan: Plan, pick: GitPick) {
  if (r.stamp !== plan.repoStamp) fail("stale_plan");
  const entry = selected(plan, pick);
  const dir = await mkdtemp(join(dirname(r.git.home), "preview-"));
  try {
    const env = {
      GIT_OBJECT_DIRECTORY: dir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(r.common, "objects"),
    };
    const after = await forCommit(r, pick, entry, env);
    // Even an ignored .gitattributes can change the object Git will store.
    if (after && pick.version === "whole")
      plan.previews.set(JSON.stringify([pick.path, !!pick.useDiskEndings]), after);
    return diff(
      {
        path: pick.path,
        binary: false,
        kind: !entry.before ? "added" : !after ? "deleted" : "modified",
        beforeMode: entry.before?.mode,
        afterMode: after?.mode,
      },
      await content(r, entry.before),
      await content(r, after, env),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function commit(
  host: Host,
  r: Repo,
  plan: Plan,
  request: Input<"commit">,
  verify: () => Promise<void>,
  transfer: Transfer = { signal: new AbortController().signal, progress: () => {} },
) {
  const { picks, message } = request;
  const author = request.author ?? r.author;
  if (!author || !validAuthor(author.name, author.email)) fail("author_required");
  if (!message.trim() || message.includes("\0")) fail("invalid_message");
  if (!picks.length || new Set(picks.map((p) => p.path)).size !== picks.length)
    fail("invalid_selection");
  const fresh = await commitPlan(host, r, plan.request);
  if (fresh.info.version !== plan.info.version) fail("stale_plan");
  const { head, branch, hooks = [], signing } = plan.info;
  if (signing && !request.sign) fail("signing_required");
  const executeHooks = approve(r, hooks, request.hookChoice);
  if (!branch) fail("detached");
  const tmp = await mkdtemp(join(dirname(r.git.home), "commit-"));
  const index = join(r.meta, "index"),
    lock = `${index}.lock`;
  const env = {
    GIT_INDEX_FILE: join(tmp, "selected"),
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  let locked: string | undefined;
  const lockOwner = (info: Awaited<ReturnType<typeof stat>>) =>
    info?.isFile() && info.nlink === 1n ? `${info.dev}:${info.ino}` : undefined;
  const ownsLock = async () => !!locked && lockOwner(await stat(lock)) === locked;
  const checkPaths = picks.map((p) => p.path);
  try {
    await r.git.run(r.root, ["read-tree", head ?? "--empty"], { env });
    const zero = "0".repeat(
      head?.length ?? (get(r, "extensions.objectformat") === "sha256" ? 64 : 40),
    );
    const lines: string[] = [];
    for (const pick of picks) {
      const item = selected(plan, pick);
      const tool = host.machine?.lfs;
      const file = await forCommit(
        r,
        pick,
        item,
        undefined,
        request.useLfs && tool ? { tool, signal: transfer.signal } : undefined,
      );
      const shown =
        pick.version === "whole" &&
        plan.previews.get(JSON.stringify([pick.path, !!pick.useDiskEndings]));
      if (shown && !matches(shown, file)) fail("stale_plan");
      if (matches(item.before, file)) fail("empty_selection");
      lines.push(`${file ? `${file.mode} ${file.oid}` : `0 ${zero}`}\t${pick.path}\0`);
    }
    const paths = new Set(checkPaths);
    // Updating a/b can evict a conflicting entry for a. Check every
    // unselected entry in both temporary indexes before publishing either.
    const remaining = async (target: NodeJS.ProcessEnv) => {
      const rows = await r.git.text(r.root, ["ls-files", "--stage", "-z"], { env: target });
      return digest(rows.split("\0").filter((row) => !paths.has(row.slice(row.indexOf("\t") + 1))));
    };
    const apply = async (target: NodeJS.ProcessEnv) => {
      const before = await remaining(target);
      await r.git.run(r.root, ["update-index", "-z", "--index-info"], {
        env: target,
        input: lines.join(""),
      });
      if ((await remaining(target)) !== before) fail("invalid_selection");
    };
    await apply(env);
    const tree = checkedOid(await r.git.text(r.root, ["write-tree"], { env }));
    const body = `${message.trim()}\n`;
    if (executeHooks) {
      const baseline = await workingVersion(r);
      const path = join(tmp, "COMMIT_EDITMSG");
      await writeFile(path, body, { flag: "wx", mode: 0o600 });
      for (const hook of hooks) {
        if (hook.name === "post-commit") continue;
        await verify();
        const args =
          hook.name === "pre-commit"
            ? []
            : hook.name === "prepare-commit-msg"
              ? [path, "message"]
              : [path];
        const error = await runHook(host, r, hook, transfer, env, args).then(
          () => undefined,
          (e: unknown) => e,
        );
        if ((await regular(path))?.toString() !== body) fail("hook_message_changed");
        if (
          (await r.git.text(r.root, ["write-tree"], { env })) !== tree ||
          (await workingVersion(r)) !== baseline ||
          (await indexState(r)).hash !== plan.indexHash
        )
          fail("hook_changed");
        if (error) throw error;
      }
    }
    if (transfer.signal.aborted) fail("cancelled");
    const args = ["commit-tree", tree, ...(head ? ["-p", head] : []), "-F", "-"];
    const committedOid = checkedOid(
      signing
        ? await sign(host, r, args, env, body, transfer)
        : await r.git.text(r.root, args, { env, input: body }),
    );
    if (signing) {
      const raw = await r.git.text(r.root, ["cat-file", "commit", committedOid]);
      const header = raw.slice(0, raw.indexOf("\n\n"));
      if (
        !/^gpgsig(?:-sha256)? -----BEGIN PGP SIGNATURE-----\n(?: .*\n)+ -----END PGP SIGNATURE-----$/m.test(
          header,
        )
      )
        fail("signing_required");
    }
    // Build the user's next index from a copy of the real one. Take Git's
    // own lock before checking it again, then compare-and-swap the branch.
    const handle = await open(lock, "wx", 0o600).catch(() => fail("git_busy"));
    try {
      locked = lockOwner(await handle.stat({ bigint: true }));
      if (!locked) fail("git_busy");
      const original = await indexState(r);
      if (original.hash !== plan.indexHash) fail("stale_plan");
      const target = { GIT_INDEX_FILE: join(tmp, "next") };
      if (original.bytes) {
        const f = await open(target.GIT_INDEX_FILE, "wx", 0o600);
        try {
          await f.writeFile(original.bytes);
        } finally {
          await f.close();
        }
      } else await r.git.run(r.root, ["read-tree", "--empty"], { env: target });
      await apply(target);
      const next = await regular(target.GIT_INDEX_FILE, 128 * 1024 * 1024);
      if (!next) fail();
      await handle.writeFile(next);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await verify();
    await writable(r, "commit", true);
    if (
      digest((await hookList(r, "commit")).map((h) => h.digest)) !==
      digest(hooks.map((h) => h.digest))
    )
      fail("stale_plan");
    if (transfer.signal.aborted) fail("cancelled");
    const filters = await attributeFilters(r, checkPaths);
    for (const path of checkPaths)
      if (filters.get(path) !== plan.items.get(path)?.file.filter) fail("stale_plan");
    await checkRef(r, `refs/heads/${branch}`);
    for (const pick of picks) {
      if (fingerprint(await fileStat(r.root, pick.path)) !== selected(plan, pick).stamp)
        fail("stale_plan");
    }
    if (!(await ownsLock())) fail("git_busy");
    const now = await current(r);
    if (now.head !== head || now.branch !== branch || (await indexState(r)).hash !== plan.indexHash)
      fail("stale_plan");
    r.git.state?.begin(r.key, plan.info, committedOid, picks.length);
    try {
      await r.git.run(
        r.root,
        [
          "update-ref",
          "--no-deref",
          "-m",
          "OliverCode",
          `refs/heads/${branch}`,
          committedOid,
          head ?? zero,
        ],
        { env },
      );
    } catch {
      if ((await current(r)).head !== committedOid) fail("check_commit");
    }
    try {
      for (let i = 0; ; i++) {
        if ((await indexState(r)).hash !== plan.indexHash || !(await ownsLock()))
          fail("stale_plan");
        try {
          await rename(lock, index);
          locked = undefined;
          break;
        } catch (e) {
          if (i === 2) throw e;
          await wait(40);
        }
      }
      let hookResult: "skipped" | "failed" | "changed" | undefined =
        hooks.length && !executeHooks ? "skipped" : undefined;
      const post = hooks.find((h) => h.name === "post-commit");
      if (executeHooks && post) {
        try {
          const before = await workingVersion(r);
          await runHook(host, r, post, transfer, {}, []);
          if ((await workingVersion(r)) !== before) hookResult = "changed";
        } catch {
          hookResult = "failed";
        }
      }
      return { committedOid, indexState: "synced" as const, checkPaths: [], hookResult };
    } catch {
      return { committedOid, indexState: "check" as const, checkPaths };
    }
  } finally {
    if (await ownsLock().catch(() => false)) await unlink(lock).catch(() => {});
    await rm(tmp, { force: true, recursive: true, maxRetries: 2 }).catch(() => {});
  }
}
