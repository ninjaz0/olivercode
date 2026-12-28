import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  EnginePort,
  ForgeAction,
  ForgePlan,
  ForgeReceipt,
  ForgeRepo,
  ForgeScope,
  GitApi,
  GitCommit,
  GitPushPlan,
  Handlers,
} from "@olivercode/contracts";
import { siteGitUrl } from "@olivercode/contracts";
import type { createGit } from "@olivercode/git";
import { z } from "zod";
import { once } from "./actions.ts";
import type { Cli, CliOptions } from "./cli.ts";
import type { SiteDriver } from "./driver.ts";
import { type GitHub, obj, root } from "./github.ts";
import { trusted } from "./install.ts";
import {
  addressRepo,
  codeOf,
  fail,
  hash,
  type Input,
  key,
  masked,
  match,
  type Records,
  redact,
  sensitive,
} from "./safety.ts";
import type { Connections } from "./sites/connection.ts";

export interface Host extends CliOptions {
  sites?: import("./sites/connection.ts").SiteHost;
  engine: EnginePort;
  git: Handlers<typeof GitApi>;
  gitPath: string;
  prepareReplay?: Awaited<ReturnType<typeof createGit>>["prepareReplay"];
  preparePull: Awaited<ReturnType<typeof createGit>>["preparePull"];
  isTrusted: (dir: string) => Promise<boolean>;
  exclusive: <T>(root: string, fn: () => Promise<T>) => Promise<T>;
  // Local bare repositories in integration tests only. Never part of IPC.
  fixture?: { repo: ForgeRepo; remote: string };
}
type Local = Exclude<ForgeAction, { number: number }>;
type Preview = Omit<ForgePlan, "planId" | "expiresAt" | "version">;
const receipt = z.object({ id: z.string(), private: z.boolean() });
const cap = 1000;
const url = (s: ForgeScope) => `https://${s.repo.host}/${s.repo.owner}/${s.repo.name}.git`;
export async function taskFor(host: Host, taskId: string) {
  const r = await host.engine.request({ type: "tasks" });
  if (r.type !== "tasks") fail("task_missing");
  const t = r.tasks.find((x) => x.taskId === taskId && !x.sideOf);
  if (
    !t ||
    t.folderMissing ||
    !(await host.isTrusted(t.projectDir)) ||
    !(await host.isTrusted(t.workDir))
  )
    fail("untrusted_project");
  return t;
}
async function config(dir: string) {
  const path = join(dir, ".git", "config");
  if ((await realpath(path)) !== path) fail("unsafe_config");
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) fail("unsafe_config");
  const before = await readFile(path);
  if (
    /^\s*\[\s*(?:remote|include|branch)\b/im.test(before.toString()) ||
    /\\\r?\n/.test(before.toString())
  )
    fail("unsafe_config");
  return { path, before, mode: info.mode & 0o777, version: hash([before, info.ino]) };
}
async function bind(dir: string, remote: string, version: string) {
  const { path, before, mode } = await config(dir),
    lock = `${path}.lock`;
  // A backslash starts an escape in this file. Only a test's own path can have one.
  const address = remote.replaceAll("\\", "/");
  const body = `\n[remote "origin"]\n\turl = ${address}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  await writeFile(lock, Buffer.concat([before, Buffer.from(body)]), {
    flag: "wx",
    mode,
    flush: true,
  });
  try {
    if ((await config(dir)).version !== version) fail("stale_plan");
    await rename(lock, path);
  } finally {
    await rm(lock, { force: true });
  }
}
export function local(
  host: Host,
  cli: Cli,
  gh: GitHub,
  store: Records,
  registry: Connections,
  sites: SiteDriver,
) {
  const { git, engine } = host;
  const address = (s: ForgeScope) => {
    if (host.fake && host.fixture && match(host.fixture.repo, s.repo)) return host.fixture.remote;
    return s.repo.site ? (siteGitUrl(registry.find(s).repo) ?? fail("unsupported")) : url(s);
  };
  const verify = (s: ForgeScope, signal: AbortSignal) =>
    s.repo.site ? sites.verify(s, signal) : cli.verify(s, signal);
  async function branches(s: ForgeScope, branch: string, target?: string, signal?: AbortSignal) {
    if (!s.repo.site) return gh.refs(s, branch, target, signal);
    const access = await sites.capabilities(s);
    if (!access.abilities.includes("upload")) fail("forbidden");
    if (!target) return { access, head: undefined, base: undefined, existing: undefined };
    if (!access.abilities.includes("open")) fail("unsupported");
    const { api, request } = await registry.open(s, signal);
    return {
      access,
      ...(await (api.refs ?? fail("unsupported"))(request, access.id, branch, target)),
    };
  }
  const resolve = (value: string, domain?: string) => {
    if (host.fake && host.fixture?.remote === value) return host.fixture.repo;
    const connected = registry.sites().filter(({ repo }) => {
      if (domain && repo.host !== domain) return false;
      const url = siteGitUrl(repo);
      if (!url) return false;
      if (value === url) return true;
      if (repo.site.kind === "azure") return false;
      return (
        value === url.slice(0, -4) ||
        (repo.site.origin === `https://${repo.host}` &&
          value === url.replace(`https://${repo.host}/`, `git@${repo.host}:`))
      );
    });
    if (connected.length > 1) fail("account_mismatch");
    if (connected[0]) return connected[0].repo;
    const parsed = addressRepo(value);
    return parsed && (!domain || domain === parsed.host) && cli.registered(parsed.host)
      ? parsed
      : undefined;
  };
  async function target({ taskId }: Input<"target">) {
    const { workDir } = await taskFor(host, taskId);
    const status = await git.status({ workDir });
    if (status.kind !== "git") fail("not_git");
    const { head, branch } = status;
    let repo: ForgeRepo | undefined, url: string | undefined;
    if (head && branch) {
      try {
        const t = await git.pushTarget({ workDir, expectedHead: head });
        repo = resolve(t.url);
        if (repo) url = t.url;
      } catch (e) {
        if (codeOf(e) !== "no_remote") throw e;
      }
    }
    return { workDir, head, branch, repo, url };
  }
  async function history(workDir: string, head: string) {
    const commits: GitCommit[] = [];
    while (commits.length < cap) {
      const page = await git.commits({ workDir, head, limit: 200, offset: commits.length });
      commits.push(...page.commits);
      if (!page.more) return commits;
      if (!page.commits.length) break;
    }
    return fail("too_many_commits");
  }
  async function summarize(workDir: string, items: GitCommit[], signal?: AbortSignal) {
    const paths = new Set<string>();
    for (const { oid } of items) {
      if (signal?.aborted) fail("cancelled");
      const r = await git.changes({ workDir, source: { kind: "commit", oid } });
      if (r.truncated) fail("missing_history");
      for (const c of r.changes)
        for (const p of [c.oldPath, c.path]) if (p && sensitive(p)) paths.add(redact(p));
    }
    return {
      sensitive: [...paths].sort(),
      commits: items.map((c) => ({
        oid: c.oid,
        author: masked(c.author),
        subject: masked(c.subject),
      })),
    };
  }
  async function remote(workDir: string, head: string, s: ForgeScope) {
    try {
      const t = await git.pushTarget({ workDir, expectedHead: head });
      if (!match(resolve(t.url, s.repo.host), s.repo)) fail("repo_mismatch");
      return t;
    } catch (e) {
      if (codeOf(e) !== "no_remote") throw e;
    }
  }
  async function lookup(s: ForgeScope) {
    const data = obj(await cli.api(s.repo.host, root(s)));
    if (
      typeof data.node_id !== "string" ||
      typeof data.private !== "boolean" ||
      String(data.full_name).toLowerCase() !== `${s.repo.owner}/${s.repo.name}`.toLowerCase()
    )
      fail("repo_mismatch");
    return { id: data.node_id, private: data.private };
  }
  async function prepare(
    s: ForgeScope,
    a: Local,
    input: Input<"plan">,
    signal?: AbortSignal,
    retained?: GitPushPlan,
  ) {
    const t = await taskFor(host, a.taskId),
      workDir = t.workDir;
    const status = await git.status({ workDir });
    if (status.kind !== "git" || !status.branch || status.head !== a.head || status.conflicted)
      fail("stale_plan");
    const dest = await remote(workDir, a.head, s);
    const branch = dest?.branch ?? status.branch;
    const common = {
      repo: s.repo,
      account: s.account,
      action: a,
      branch,
      sensitive: [],
      commits: [],
    };
    const k = key(s, hash(t.projectDir));
    let preview: Preview,
      stamp: unknown,
      transfer: GitPushPlan | undefined,
      configVersion: string | undefined;
    if (a.kind === "publish") {
      if (
        dest ||
        t.projectDir !== workDir ||
        s.account.toLowerCase() !== s.repo.owner.toLowerCase()
      )
        fail("repo_mismatch");
      configVersion = (await config(workDir)).version;
      try {
        await lookup(s);
        fail("already_exists");
      } catch (e) {
        if (codeOf(e) !== "not_found") throw e;
      }
      preview = {
        ...common,
        private: !a.public,
        ...(await summarize(workDir, await history(workDir, a.head), signal)),
      };
    } else {
      const refs = await branches(s, branch, a.kind === "open" ? a.baseBranch : undefined, signal);
      stamp = refs;
      if (a.kind === "open") {
        if (!dest || refs.head !== a.head) fail("upload_first");
        if (
          !refs.access.abilities.includes("open") ||
          branch === a.baseBranch ||
          typeof refs.base !== "string" ||
          !a.title.trim()
        )
          fail("invalid_base");
        preview = {
          ...common,
          private: refs.access.private,
          baseBranch: a.baseBranch,
          base: refs.base,
          existing: refs.existing,
        };
      } else {
        if (!refs.access.abilities.includes("upload")) fail("forbidden");
        if (!dest && s.repo.site) {
          if (t.projectDir !== workDir) fail("repo_mismatch");
          configVersion = (await config(workDir)).version;
        } else if (!dest) {
          const created = store.get("created", k, receipt);
          if (
            !created ||
            created.id !== refs.access.id ||
            created.private !== refs.access.private ||
            t.projectDir !== workDir ||
            refs.head
          )
            fail("repo_mismatch");
          configVersion = (await config(workDir)).version;
        }
        if (dest?.unconfirmed) fail("check_upload");
        if (refs.head === a.head) fail("up_to_date");
        // Git owns the one-use authorization and the upload receipt. Keep its original
        // plan in memory. Git rechecks the target, history, hooks and grant on push.
        if (dest) {
          const actionId = input.actionId ?? randomUUID();
          const stop = () => {
            void git.cancel({ actionId }).catch(() => {});
          };
          if (signal?.aborted) fail("cancelled");
          signal?.addEventListener("abort", stop, { once: true });
          try {
            transfer =
              retained ??
              (await git.pushPlan({
                workDir,
                planId: dest.planId,
                version: dest.version,
                actionId,
                access: input.access,
              }));
          } finally {
            signal?.removeEventListener("abort", stop);
          }
          if (
            (!s.repo.site && transfer.previous !== refs.head) ||
            transfer.head !== a.head ||
            transfer.url !== dest.url ||
            transfer.branch !== branch
          )
            fail("stale_plan");
        }
        const items = transfer?.commits ?? (await history(workDir, a.head));
        preview = {
          ...common,
          private: refs.access.private,
          bind: !dest,
          previous: transfer?.previous,
          hooks: transfer?.hooks,
          ...(await summarize(workDir, items, signal)),
        };
      }
    }
    const version = hash([
      preview,
      stamp,
      workDir,
      configVersion,
      dest?.version,
      transfer?.version,
    ]);
    return { preview, version, transfer, configVersion, workDir, access: input.access, k };
  }
  async function execute(
    s: ForgeScope,
    a: Local,
    p: Awaited<ReturnType<typeof prepare>>,
    input: Input<"execute">,
    signal: AbortSignal,
  ): Promise<ForgeReceipt> {
    const { workDir, preview, configVersion, k, access } = p;
    await verify(s, signal);
    if (a.kind === "publish") {
      const published = await once<"created" | "unknown">(
        store,
        key(s, "publish"),
        async () => {
          const result = obj(
            await cli.api(
              s.repo.host,
              "user/repos",
              { name: s.repo.name, private: !a.public, auto_init: false },
              "POST",
              signal,
            ),
          );
          const found = await lookup(s);
          if (result.node_id !== found.id || found.private !== !a.public) fail("result_unknown");
          store.put("created", k, found);
          return "created";
        },
        async () => {
          // The plan just checked that this name was free, and only this account can
          // create it, so an empty match is ours. Uploading still needs it to be empty.
          const found = await lookup(s).catch((e: unknown) => {
            if (codeOf(e) !== "not_found") throw e;
          });
          if (!found || found.private !== !a.public) return "unknown";
          store.put("created", k, found);
          return "created";
        },
        { repeat: true },
      );
      return { outcome: published };
    }
    if (a.kind === "open") {
      let number = preview.existing;
      if (number) return { outcome: "existing", number };
      const outcome = await once<"opened" | "unknown">(
        store,
        key(s, "open", preview.branch, a.baseBranch, a.head),
        async () => {
          if (s.repo.site) {
            const { api, request, site } = await registry.open(s, signal);
            if (!site.publish || a.maintainers) fail("forbidden");
            const source = preview.branch ?? fail();
            const opened = await (api.open ?? fail("unsupported"))(request, {
              source,
              target: a.baseBranch,
              title: a.title,
              body: a.body,
              draft: a.draft,
            });
            const checked = await branches(s, source, a.baseBranch, signal);
            if (
              checked.head !== a.head ||
              checked.base !== preview.base ||
              checked.existing !== opened
            )
              fail("result_unknown");
            number = checked.existing;
            return "opened";
          }
          const result = obj(
            await cli.api(
              s.repo.host,
              `${root(s)}/pulls`,
              {
                title: a.title,
                body: a.body,
                head: preview.branch,
                base: a.baseBranch,
                draft: a.draft,
                maintainer_can_modify: a.maintainers,
              },
              "POST",
              signal,
            ),
          );
          number = z.int().positive().parse(result.number);
          if (obj(result.head).sha !== a.head || obj(result.base).sha !== preview.base)
            fail("result_unknown");
          return "opened";
        },
        async () => {
          const refs = await branches(s, preview.branch ?? fail(), a.baseBranch, signal);
          if (refs.head !== a.head || refs.base !== preview.base || !refs.existing)
            return "unknown";
          number = refs.existing;
          return "opened";
        },
        { repeat: true },
      );
      return { outcome, number: outcome === "opened" ? number : undefined };
    }
    if (configVersion) {
      await host.exclusive(workDir, async () => {
        const current = await taskFor(host, a.taskId);
        if (current.workDir !== workDir || signal.aborted) fail("stale_plan");
        await bind(workDir, address(s), configVersion);
      });
    }
    const actionId = input.actionId;
    const stop = () => {
      void git.cancel({ actionId }).catch(() => {});
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      let plan = p.transfer;
      if (!plan) {
        const target = (await remote(workDir, a.head, s)) ?? fail("repo_mismatch");
        if (target.branch !== preview.branch || signal.aborted) fail("stale_plan");
        plan = await git.pushPlan({
          workDir,
          actionId,
          planId: target.planId,
          version: target.version,
          access,
        });
        if (plan.hooks?.length) fail("hooks_required");
      }
      if (
        plan.previous !== preview.previous ||
        plan.branch !== preview.branch ||
        plan.head !== a.head ||
        hash(plan.commits.map((c) => c.oid)) !== hash(preview.commits.map((c) => c.oid))
      )
        fail("stale_plan");
      await verify(s, signal);
      if (signal.aborted) fail("cancelled");
      const result = await git.push({
        workDir,
        actionId,
        planId: plan.planId,
        version: plan.version,
        hookChoice: input.hookChoice,
      });
      const ok = result.outcome === "verified" && result.head === a.head;
      store.put("upload", key(s), { git: ok ? "verified" : "unknown", at: Date.now() });
      return {
        outcome: ok ? "uploaded" : result.outcome === "unchanged" ? "unchanged" : "unknown",
      };
    } catch (e) {
      if (codeOf(e) === "remote_failed") {
        store.put("upload", key(s), { git: "denied", at: Date.now() });
        fail("remote_failed");
      }
      throw e;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
  async function prepareCopy(
    s: ForgeScope,
    a: Extract<ForgeAction, { kind: "copy" }>,
    isPrivate: boolean,
    signal: AbortSignal,
  ) {
    const { projectDir } = await taskFor(host, a.taskId);
    const githubCli =
      isPrivate && !host.fake && !host.simulate
        ? await trusted(host.dir, host.projects, host.env)
        : undefined;
    const source = await host.preparePull(
      {
        projectDir,
        head: a.head,
        number: a.number,
        url: address(s),
        private: isPrivate,
        githubCli,
      },
      signal,
    );
    return {
      info: source.info,
      async apply(
        access: Input<"execute">["copyAccess"],
        signal: AbortSignal,
      ): Promise<ForgeReceipt> {
        try {
          await source.bring(access, signal);
        } catch (error) {
          if (signal.aborted) fail("cancelled");
          if (codeOf(error) === "remote_failed") fail("fetch_failed");
          throw error;
        }
        const now = await gh.inspect(s, a.number, signal);
        const task = await taskFor(host, a.taskId);
        if (now.item.head !== a.head || now.item.base !== a.base || task.projectDir !== projectDir)
          fail("stale_plan");
        if (signal.aborted) fail("cancelled");
        const taskId = randomUUID();
        const r = await engine.request({
          type: "branch",
          commandId: randomUUID(),
          newTaskId: taskId,
          taskId: a.taskId,
          copy: { base: `PR-${a.number}`, baseCommit: a.head },
        });
        if (r.type !== "receipt" || r.status !== "done") fail("copy_failed");
        return { outcome: "copied", taskId, number: a.number };
      },
    };
  }
  async function prepareReplay(
    s: ForgeScope,
    a: Extract<ForgeAction, { kind: "replay" }>,
    branches: string[],
    signal: AbortSignal,
  ) {
    const { projectDir } = await taskFor(host, a.taskId);
    const githubCli =
      !host.fake && !host.simulate ? await trusted(host.dir, host.projects, host.env) : undefined;
    const first = a.layers[0] ?? fail("invalid_stack");
    return (host.prepareReplay ?? fail("unsupported"))(
      {
        projectDir,
        url: address(s),
        base: first.base,
        baseBranch: branches[0] ?? fail("invalid_stack"),
        layers: a.layers.map((x, i) => ({
          ...x,
          branch: branches[i + 1] ?? fail("invalid_stack"),
        })),
        githubCli,
      },
      signal,
    );
  }
  return { target, prepare, execute, prepareCopy, prepareReplay };
}
