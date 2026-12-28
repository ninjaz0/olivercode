import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { type GitPushPlan, type GitReceipt, ServiceError } from "@olivercode/contracts";
import { type Access, sshAddress } from "./access.ts";
import { workingVersion } from "./commit.ts";
import { approve, hookList, runHook } from "./hooks.ts";
import type { Input } from "./process.ts";
import { branchName, checkedOid, digest, fail, type Git, type Step, same } from "./process.ts";
import { checkRef, current, get, type Host, history, type Repo, writable } from "./repo.ts";

export type Transfer = { access?: Access; signal: AbortSignal; progress: Step };
export async function address(host: Host, value: string) {
  if (host.testRemoteRoot && isAbsolute(value)) {
    const path = await realpath(value);
    if (
      !same(path, value) ||
      relative(host.testRemoteRoot, path).split(sep).includes("..") ||
      isAbsolute(relative(host.testRemoteRoot, path)) ||
      path === host.testRemoteRoot
    )
      fail("invalid_url");
    return { url: path, protocol: "file" };
  }
  if (sshAddress(value)) return { url: value, protocol: "ssh" };
  // Git stores a URL-encoded path after cloning a non-ASCII repository.
  if (value.includes("%")) {
    try {
      value = value.replace(/(?:%[89a-f][a-f0-9])+/gi, (encoded) => decodeURIComponent(encoded));
    } catch {
      fail("invalid_url");
    }
  }
  if (
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/[\p{L}\p{N}_.~/-]+$/iu.test(value) ||
    value.length > 2048 ||
    value.split("/").some((part) => part === "." || part === "..")
  )
    fail("invalid_url");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail("invalid_url");
  }
  const parts = url.pathname.split("/").slice(1);
  if (parts.at(-1) === "") parts.pop();
  if (parts.length < 2 || parts.some((p) => !p)) fail("invalid_url");
  if (
    (["github.com", "www.github.com", "gitee.com", "bitbucket.org"].includes(url.hostname) &&
      parts.length !== 2) ||
    parts.includes("-") ||
    /\/(?:tree|blob|commits|issues|pull|src)\//.test(url.pathname)
  )
    fail("repo_url_required");
  return { url: url.href.replace(/\/$/, ""), protocol: "https" };
}
async function remote(
  host: Host,
  r: Repo,
  push: boolean,
  known?: { branch?: string; head?: string },
) {
  const { branch, head } = known ?? (await current(r));
  if (!branch) fail("detached");
  const key = `branch.${branch}.`;
  const upstream = get(r, `${key}remote`);
  const name =
    (push ? (get(r, `${key}pushremote`) ?? get(r, "remote.pushdefault")) : undefined) ??
    upstream ??
    "origin";
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name) || name.includes("..")) fail("no_remote");
  const remote = `remote.${name}.`;
  if (push && (get(r, `${remote}push`) !== undefined || get(r, `${remote}mirror`) !== undefined))
    fail("unsafe_config");
  const values =
    (push ? r.settings.get(`${remote}pushurl`) : undefined) ?? r.settings.get(`${remote}url`);
  if (!values?.length) fail("no_remote");
  if (values.length !== 1) fail("ambiguous_remote");
  const { url, protocol } = await address(host, values[0] ?? "");
  const merge = get(r, `${key}merge`);
  if (merge && !merge.startsWith("refs/heads/")) fail("invalid_branch");
  const to = branchName(upstream === name && merge ? merge.slice(11) : branch);
  return { remote: name, branch: to, source: branch, url, protocol, head };
}
type Remote = Awaited<ReturnType<typeof remote>>;
export function network(
  to: { protocol: string; url: string },
  transfer?: Transfer,
  access = transfer?.access,
) {
  if (access && access.url !== to.url) fail("stale_plan");
  if (to.protocol === "ssh" && !access) fail("ssh_fingerprint");
  access?.validate();
  return {
    env: { GIT_ALLOW_PROTOCOL: to.protocol, ...access?.env },
    transportGit: access?.transportGit,
    transportSettings: access?.transportSettings,
    timeout: transfer ? 600000 : 30000,
    signal: transfer?.signal,
    progress: transfer?.progress,
  };
}
export function networkError(err: unknown): never {
  if (err instanceof ServiceError && err.code !== "git_failed") throw err;
  fail("remote_failed");
}
async function lookup(git: Git, to: Remote, transfer?: Transfer, access = transfer?.access) {
  const ref = `refs/heads/${to.branch}`;
  const reply = await git
    .text(git.home, ["ls-remote", "--refs", "--", to.url, ref], network(to, transfer, access))
    .catch(networkError);
  if (!reply) return;
  const [oid, name] = reply.split("\t");
  if (name !== ref) fail("remote_failed");
  return checkedOid(oid);
}
// Network commands run in a fresh bare repository. The checkout's config,
// push rules and helpers have no authority in that process.
export async function isolated<T>(r: Repo, work: (dir: string, objects: string) => Promise<T>) {
  const dir = await mkdtemp(join(dirname(r.git.home), "network-"));
  try {
    await r.git.run(dir, [
      "init",
      "--bare",
      "--quiet",
      `--template=${r.git.home}`,
      `--object-format=${get(r, "extensions.objectformat") ?? "sha1"}`,
    ]);
    return await work(dir, join(r.common, "objects"));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
export const destination = (to: { url: string; branch: string }) => digest([to.url, to.branch]);
// Resolve just the local configuration, without contacting the host. A receipt
// for a previous branch or a changed push URL must never label today's target.
export async function lastUpload(host: Host, r: Repo, known: { branch?: string; head?: string }) {
  const to = await remote(host, r, true, known).catch(() => undefined);
  if (to) return r.git.state?.last(r.key, "push", destination(to));
}
function unconfirmed(r: Repo, to: Remote) {
  const last = r.git.state?.last(r.key, "push", destination(to));
  return last?.outcome === "unknown" ? last : undefined;
}
export async function verifyUpload(
  host: Host,
  r: Repo,
  target: Awaited<ReturnType<typeof pushTarget>>,
  transfer: Transfer,
) {
  const to = await remote(host, r, true);
  const pending = unconfirmed(r, to);
  if (!pending || target.unconfirmed?.id !== pending.id || digest([r.stamp, to]) !== target.version)
    fail("stale_plan");
  transfer.progress("checking");
  const tip = await lookup(r.git, to, transfer);
  let outcome: GitReceipt["outcome"] =
    tip === pending.head ? "verified" : tip === pending.previous ? "unchanged" : "unknown";
  if (tip && outcome === "unknown") {
    const test = await r.git.run(r.root, ["merge-base", "--is-ancestor", pending.head, tip], {
      accept: [1, 128],
    });
    if (!test.code) outcome = "verified";
  }
  r.git.state?.finish(pending.id, outcome);
  return { ...pending, outcome, at: Date.now() };
}
export async function pushTarget(host: Host, r: Repo, expectedHead?: string) {
  await writable(r, "push");
  const to = await remote(host, r, true);
  if (!to.head) fail("no_commits");
  if (expectedHead && expectedHead !== to.head) fail("stale_plan");
  return {
    planId: randomUUID(),
    version: digest([r.stamp, to]),
    unconfirmed: unconfirmed(r, to),
    head: to.head,
    source: to.source,
    remote: to.remote,
    branch: to.branch,
    url: to.url,
  };
}
export async function pushPlan(
  host: Host,
  r: Repo,
  transfer: Transfer,
  targetVersion: string,
  ownEmail?: string,
): Promise<GitPushPlan> {
  await writable(r, "push");
  const to = await remote(host, r, true);
  const { remote: name, url, source, branch, head } = to;
  if (!head) fail("no_commits");
  if (digest([r.stamp, to]) !== targetVersion) fail("stale_plan");
  if (unconfirmed(r, to)) fail("check_upload");
  transfer.progress("connecting");
  const previous = await lookup(r.git, to, transfer);
  if (previous === head) fail("up_to_date");
  if (previous) {
    const test = await r.git.run(r.root, ["merge-base", "--is-ancestor", previous, head], {
      accept: [1, 128],
    });
    if (test.code !== 0) fail("diverged");
  }
  if ((await r.git.text(r.root, ["rev-parse", "--is-shallow-repository"])) !== "false")
    fail("missing_history");
  const { commits, more } = await history(r, head, previous, 1000, 0, ownEmail);
  if (more) fail("too_many_commits");
  // A normal Git push only transfers the pointers. Do not publish an
  // unusable checkout without a separately authorised LFS upload.
  const lfs = await r.git.text(r.root, [
    "log",
    "--format=%H",
    "--max-count=1",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "-G^oid sha256:[0-9a-f]{64}$",
    previous ? `${previous}..${head}` : head,
    "--",
  ]);
  if (lfs) fail("lfs_upload");
  return {
    planId: randomUUID(),
    hooks: await hookList(r, "push"),
    version: digest([r.stamp, to, previous]),
    remote: name,
    url,
    source,
    branch,
    head,
    previous,
    commits,
  };
}
export async function push(
  host: Host,
  r: Repo,
  plan: GitPushPlan,
  transfer: Transfer,
  verify: () => Promise<void>,
  hookChoice?: Input<"push">["hookChoice"],
) {
  const to = await remote(host, r, true);
  const { head, previous } = plan;
  if (digest([r.stamp, to, previous]) !== plan.version) fail("stale_plan");
  transfer.progress("connecting");
  if ((await lookup(r.git, to, transfer)) !== previous) fail("stale_plan");
  await isolated(r, async (dir, objects) => {
    await verify();
    await writable(r, "push");
    if (digest([r.stamp, await remote(host, r, true), previous]) !== plan.version)
      fail("stale_plan");
    const hooks = await hookList(r, "push");
    if (digest(hooks) !== digest(plan.hooks ?? []))
      fail(hooks.length && !plan.hooks?.length ? "hooks_required" : "stale_plan");
    if (approve(r, hooks, hookChoice)) {
      const before = await workingVersion(r);
      for (const hook of hooks)
        await runHook(
          host,
          r,
          hook,
          transfer,
          {},
          [to.remote, to.url],
          `refs/heads/${to.source} ${head} refs/heads/${to.branch} ${previous ?? "0".repeat(head.length)}\n`,
        );
      await verify();
      if ((await workingVersion(r)) !== before) fail("hook_changed");
      if (
        digest([r.stamp, await remote(host, r, true), await lookup(r.git, to, transfer)]) !==
        plan.version
      )
        fail("stale_plan");
    }
    if (unconfirmed(r, to)) fail("check_upload");
    transfer.progress("sending");
    const opts = network(to, transfer);
    if (transfer.signal.aborted) fail("cancelled");
    r.git.state?.begin(r.key, plan, head, plan.commits.length);
    try {
      await r.git.run(
        dir,
        [
          "push",
          "--progress",
          "--porcelain",
          "--no-follow-tags",
          "--recurse-submodules=no",
          "--",
          to.url,
          `${head}:refs/heads/${to.branch}`,
        ],
        { ...opts, env: { ...opts.env, GIT_OBJECT_DIRECTORY: objects } },
      );
    } catch {
      // The receiver may have accepted the commit before the connection was lost.
    }
  });
  transfer.progress("checking");
  try {
    const actual = await lookup(r.git, to, undefined, transfer.access);
    // An isolated push doesn't update origin/* itself. Only advance an
    // existing, matching tracking ref. A stale local cache never undoes a receipt.
    if (actual === head) await advanceTracking(host, r, to, head, verify).catch(() => {});
    return {
      head,
      outcome:
        actual === head
          ? ("verified" as const)
          : actual === previous
            ? ("unchanged" as const)
            : ("unknown" as const),
    };
  } catch {
    return { head, outcome: "unknown" as const };
  }
}
async function advanceTracking(
  host: Host,
  r: Repo,
  pushed: Remote,
  head: string,
  verify: () => Promise<void>,
) {
  await verify();
  const { to, ref, previous } = await refreshPlan(host, r);
  if (
    !previous ||
    previous === head ||
    to.branch !== pushed.branch ||
    to.remote !== pushed.remote ||
    to.url !== pushed.url ||
    to.head !== head
  )
    return;
  if (
    (
      await r.git.run(r.root, ["merge-base", "--is-ancestor", checkedOid(previous), head], {
        accept: [1],
      })
    ).code !== 0
  )
    return;
  await r.git.run(r.root, ["update-ref", "--no-deref", ref, head, previous]);
}
export async function refreshPlan(host: Host, r: Repo) {
  await writable(r, "refs");
  const to = await remote(host, r, false);
  const ref = `refs/remotes/${to.remote}/${to.branch}`;
  await checkRef(r, ref);
  const previous = await r.git.text(r.root, ["rev-parse", "--verify", "--quiet", ref], {
    accept: [1],
  });
  return {
    to,
    ref,
    previous,
    info: {
      planId: randomUUID(),
      version: digest([r.stamp, to, previous]),
      remote: to.remote,
      branch: to.branch,
      url: to.url,
    },
  };
}
export async function refresh(
  host: Host,
  r: Repo,
  version: string,
  transfer: Transfer,
  verify: () => Promise<void>,
) {
  const { to, ref, previous, info } = await refreshPlan(host, r);
  if (info.version !== version) fail("stale_plan");
  transfer.progress("connecting");
  const tip = await lookup(r.git, to, transfer);
  if (!tip) fail("remote_deleted");
  if (previous === tip) return tip;
  await fetchObjects(r, to, transfer);
  await verify();
  if (
    (await refreshPlan(host, r)).info.version !== version ||
    (await lookup(r.git, to, transfer)) !== tip
  )
    fail("stale_plan");
  if (
    previous &&
    (
      await r.git.run(r.root, ["merge-base", "--is-ancestor", checkedOid(previous), tip], {
        accept: [1],
      })
    ).code
  )
    fail("diverged");
  if (transfer.signal.aborted) fail("cancelled");
  await r.git.run(r.root, [
    "update-ref",
    "--no-deref",
    ref,
    tip,
    previous || "0".repeat(tip.length),
  ]);
  return tip;
}

async function fetchObjects(r: Repo, to: Remote, transfer: Transfer) {
  await isolated(r, async (dir, objects) => {
    const opts = network(to, transfer);
    await r.git
      .run(
        dir,
        [
          "fetch",
          "--no-auto-maintenance",
          "--no-tags",
          "--no-recurse-submodules",
          "--no-write-fetch-head",
          "--progress",
          "--",
          to.url,
          `refs/heads/${to.branch}`,
        ],
        { ...opts, env: { ...opts.env, GIT_OBJECT_DIRECTORY: objects } },
      )
      .catch(networkError);
  });
}

// Fetch the exact online branch, even when the local tracking ref is stale.
// No local branch or tracking ref needs to move to start an isolated copy.
export async function startPlan(host: Host, r: Repo, remoteRef?: string) {
  await writable(r, "refs");
  const resolve = async (): Promise<Remote> => {
    if (!remoteRef) return remote(host, r, false);
    const [, name, branch] = /^refs\/remotes\/([\w][\w.-]*)\/(.+)$/.exec(remoteRef) ?? [];
    if (!name || !branch || name.includes("..")) fail("invalid_branch");
    const urls = r.settings.get(`remote.${name}.url`);
    if (!urls?.length) fail("no_remote");
    if (urls.length !== 1) fail("ambiguous_remote");
    const addr = await address(host, urls[0] ?? "");
    return {
      ...addr,
      remote: name,
      branch: branchName(branch),
      source: remoteRef,
      head: undefined,
    };
  };
  const to = await resolve();
  return {
    to,
    remoteRef,
    info: {
      planId: randomUUID(),
      version: digest([r.stamp, to]),
      url: to.url,
      remote: to.remote,
      branch: to.branch,
    },
  };
}

export async function fetchStart(
  host: Host,
  r: Repo,
  plan: Awaited<ReturnType<typeof startPlan>>,
  transfer: Transfer,
  verify: () => Promise<void>,
) {
  const { to, info } = await startPlan(host, r, plan.remoteRef);
  if (info.version !== plan.info.version) fail("stale_plan");
  transfer.progress("connecting");
  const tip = await lookup(r.git, to, transfer);
  if (!tip) fail("remote_deleted");
  await fetchObjects(r, to, transfer);
  await verify();
  if (transfer.signal.aborted) fail("cancelled");
  if (
    (await lookup(r.git, to, transfer)) !== tip ||
    (await startPlan(host, r, plan.remoteRef)).info.version !== info.version ||
    (await r.git.text(r.root, ["rev-parse", "--verify", `${tip}^{commit}`])) !== tip
  )
    fail("stale_plan");
  return { base: `${to.remote}/${to.branch}`, baseCommit: tip };
}
