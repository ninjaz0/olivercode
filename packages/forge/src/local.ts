import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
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
import { z } from "zod";
import { once } from "./actions.ts";
import type { Cli, CliOptions } from "./cli.ts";
import { type GitHub, obj, root } from "./github.ts";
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

export interface Host extends CliOptions {
  engine: EnginePort;
  git: Handlers<typeof GitApi>;
  gitPath: string;
  isTrusted: (dir: string) => Promise<boolean>;
  exclusive: <T>(root: string, fn: () => Promise<T>) => Promise<T>;
  // Local bare repositories in integration tests only. Never part of IPC.
  fixture?: { repo: ForgeRepo; remote: string };
}
type Local = Exclude<ForgeAction, { number: number }>;
type Preview = Omit<ForgePlan, "planId" | "expiresAt" | "version">;
const receipt = z.object({ id: z.string(), private: z.boolean() });
const command = promisify(execFile);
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
export function local(host: Host, cli: Cli, gh: GitHub, store: Records) {
  const { git, engine } = host;
  const address = (s: ForgeScope) =>
    host.fake && host.fixture && match(host.fixture.repo, s.repo) ? host.fixture.remote : url(s);
  const resolve = (value: string, domain?: string) => {
    if (host.fake && host.fixture?.remote === value) return host.fixture.repo;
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
      const refs = await gh.refs(s, branch, a.kind === "open" ? a.baseBranch : undefined, signal);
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
        if (!dest) {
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
            transfer.previous !== refs.head ||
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
    await cli.verify(s, signal);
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
          const refs = await gh.refs(s, preview.branch ?? fail(), a.baseBranch);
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
      await cli.verify(s, signal);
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
  async function copy(
    s: ForgeScope,
    a: Extract<ForgeAction, { kind: "copy" }>,
    signal: AbortSignal,
  ): Promise<ForgeReceipt> {
    const { projectDir } = await taskFor(host, a.taskId);
    const base = `oc-pr-${a.number}-${a.head.slice(0, 10)}-${randomUUID().slice(0, 8)}`;
    // Fetch a numeric pull ref in an empty bare repository, never in a checkout.
    // Only import a matching commit. Never use a source branch name from the network.
    await host.exclusive(projectDir, async () => {
      const meta = join(projectDir, ".git"),
        objects = join(meta, "objects");
      for (const folder of [meta, objects, join(meta, "refs", "heads")])
        if ((await realpath(folder)) !== folder) fail("unsafe_config");
      const scratch = await mkdtemp(join(host.dir, "fetch-"));
      try {
        const env = {
          HOME: scratch,
          USERPROFILE: scratch,
          SystemRoot: host.env.SystemRoot,
          PATH: dirname(host.gitPath),
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(scratch, "empty"),
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_ALLOW_PROTOCOL: host.fake && host.fixture ? "file" : "https",
        };
        const run = (cwd: string, args: string[], shared = false) =>
          command(
            host.gitPath,
            [
              "-c",
              "credential.helper=",
              "-c",
              "http.followRedirects=false",
              "-c",
              `core.hooksPath=${join(scratch, "empty-hooks")}`,
              "-c",
              "core.fsmonitor=false",
              "-c",
              "fetch.fsckObjects=true",
              ...args,
            ],
            {
              cwd,
              env: shared ? { ...env, GIT_OBJECT_DIRECTORY: objects } : env,
              signal,
              timeout: 180000,
              windowsHide: true,
            },
          );
        await run(scratch, ["init", "--bare", "--template="]);
        const available = await run(scratch, ["cat-file", "-t", a.head], true).then(
          (x) => x.stdout.trim() === "commit",
          () => false,
        );
        if (!available) {
          await run(
            scratch,
            [
              "fetch",
              "--no-tags",
              "--no-recurse-submodules",
              "--",
              address(s),
              `refs/pull/${a.number}/head:refs/heads/source`,
            ],
            true,
          );
          if (
            (await run(scratch, ["rev-parse", "refs/heads/source"], true)).stdout.trim() !== a.head
          )
            fail("stale_plan");
        }
        const now = await gh.inspect(s, a.number, signal);
        if (
          now.item.head !== a.head ||
          now.item.base !== a.base ||
          !(await host.isTrusted(projectDir))
        )
          fail("stale_plan");
        await run(projectDir, [
          "update-ref",
          "--no-deref",
          `refs/heads/${base}`,
          a.head,
          "0".repeat(40),
        ]);
      } catch (e) {
        if (signal.aborted) fail("cancelled");
        if (codeOf(e) === "stale_plan") throw e;
        fail("fetch_failed");
      } finally {
        await rm(scratch, { recursive: true, force: true, maxRetries: 2 });
      }
    });
    const taskId = randomUUID();
    const r = await engine.request({
      type: "branch",
      commandId: randomUUID(),
      newTaskId: taskId,
      taskId: a.taskId,
      copy: { base },
    });
    if (r.type !== "receipt" || r.status !== "done") fail("copy_failed");
    return { outcome: "copied", taskId, number: a.number };
  }
  return { target, prepare, execute, copy };
}
