import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type GitApi,
  type GitBranchPlan,
  type GitPreparation,
  type GitPushPlan,
  type Handlers,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import { keyForRoot } from "@olivercode/snapshots";
import { applyBranch, branchPlan } from "./branch.ts";
import { changes, file } from "./changes.ts";
import { commit, commitPlan, preview } from "./commit.ts";
import { candidates, prepare } from "./prepare.ts";
import { fail, Git, type GitEvent, type Input, same } from "./process.ts";
import { project } from "./projects.ts";
import { push, pushPlan, pushTarget, refresh, refreshPlan, type Transfer } from "./remote.ts";
import { branches, commits, discover, type Host, type Repo, repository, status } from "./repo.ts";

export type { Host as GitHost };

type Version = { planId: string; version: string };
type Scope = Version & { workDir: string };
class Plans<T> {
  private readonly entries = new Map<
    string,
    { value: T; dir: string; version: string; expires: number }
  >();
  save(dir: string, key: Version, value: T) {
    for (const [k, e] of this.entries)
      if (e.expires < Date.now() || this.entries.size >= 64) this.entries.delete(k);
    this.entries.set(key.planId, {
      value,
      dir,
      version: key.version,
      expires: Date.now() + 15 * 60000,
    });
  }
  read(key: Scope, consume = true) {
    const found = this.entries.get(key.planId);
    if (
      !found ||
      !same(key.workDir, found.dir) ||
      found.version !== key.version ||
      found.expires < Date.now()
    )
      fail("stale_plan");
    if (consume) this.entries.delete(key.planId);
    return found.value;
  }
  copy(dir: string, planId: string) {
    const version = this.entries.get(planId)?.version ?? fail("stale_plan");
    return this.read({ workDir: dir, planId, version });
  }
}

export async function createGit(host: Host) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "olivercode-git-")));
  const git = new Git(host.gitPath, home);
  const listeners = new Set<(event: GitEvent) => void>();
  const operations = new Map<string, AbortController>();
  const pending = new Set<Promise<unknown>>();
  const views = new Plans<{ stamp: string; view: Awaited<ReturnType<typeof changes>> }>();
  const commitsToMake = new Plans<Awaited<ReturnType<typeof commitPlan>>>();
  const targets = new Plans<Awaited<ReturnType<typeof pushTarget>>>();
  const uploads = new Plans<GitPushPlan>();
  const updates = new Plans<Version>();
  const moves = new Plans<GitBranchPlan>();
  const preparation = new Plans<GitPreparation>();
  const refreshed = new Map<string, number>();
  const authors = new Map<string, { head: string; email: string }>();
  let closed = false;
  function emit(event: GitEvent) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        /* Observers cannot affect receipts. */
      }
    }
  }
  async function action<T>(id: string, work: (transfer: Transfer) => Promise<T>) {
    if (closed || operations.has(id)) fail("project_busy");
    const c = new AbortController();
    operations.set(id, c);
    let last = "";
    try {
      return await work({
        signal: c.signal,
        progress(phase, percent) {
          const next = phase + percent;
          if (last !== next) emit({ type: "progress", actionId: id, phase, percent });
          last = next;
        },
      });
    } finally {
      operations.delete(id);
    }
  }
  const repo = (dir: string) => repository(host, git, dir);
  async function write<T>(
    workDir: string,
    operation: (r: Repo, verify: () => Promise<void>) => Promise<T>,
  ) {
    const start = await repo(workDir);
    return host.exclusive(start.root, async () => {
      const verify = async () => {
        if ((await repo(workDir)).stamp !== start.stamp) fail("stale_plan");
      };
      await verify();
      try {
        return await operation(start, verify);
      } finally {
        emit({ type: "changed", workDir });
      }
    });
  }
  async function trusted(dir: string) {
    if (!(await host.isTrusted(dir))) fail("untrusted_project");
  }
  async function setupCopy(
    task: { projectDir: string; workDir: string },
    planId: string,
    signal: AbortSignal,
  ) {
    const plan = preparation.copy(task.projectDir, planId);
    if (!plan.copy || !same((await host.copyOwner(task.workDir)) ?? "", task.projectDir))
      fail("invalid_copy");
    await trusted(task.workDir);
    const { exitCode } = await prepare(plan, task.workDir, signal);
    if (exitCode !== 0) fail("prepare_failed");
  }
  const handlers: Handlers<typeof GitApi> = {
    async status({ workDir }) {
      const location = await discover(host, workDir);
      if (!location) return { kind: "folder" };
      if (!location.allowed) return { kind: "needs_root", root: location.root };
      return status(await repo(workDir), refreshed.get(keyForRoot(location.root)));
    },
    async branches(input) {
      return branches(await repo(input.workDir), input);
    },
    async commits(input) {
      return commits(await repo(input.workDir), input);
    },
    async changes({ workDir, source }) {
      const r = await repo(workDir);
      const view = await changes(r, source);
      views.save(workDir, { planId: view.info.viewId, version: r.stamp }, { stamp: r.stamp, view });
      return view.info;
    },
    async file({ workDir, viewId, path }) {
      const r = await repo(workDir);
      const { view } = views.read({ workDir, planId: viewId, version: r.stamp }, false);
      const entry = view.entries.get(path);
      if (!entry) fail("invalid_selection");
      return file(r, entry);
    },
    async commitPlan(input) {
      const plan = await commitPlan(host, await repo(input.workDir), input);
      commitsToMake.save(input.workDir, plan.info, plan);
      return plan.info;
    },
    async commitFile(input) {
      const plan = commitsToMake.read(input, false);
      return preview(await repo(input.workDir), plan, input.pick);
    },
    async commit(input) {
      return write(input.workDir, async (r, verify) => {
        const plan = commitsToMake.read(input);
        const receipt = await commit(host, r, plan, input, verify);
        const email = input.author?.email ?? r.author?.email;
        if (email) authors.set(r.root, { email, head: receipt.committedOid });
        return receipt;
      });
    },
    async pushTarget({ workDir, expectedHead }) {
      const target = await pushTarget(host, await repo(workDir), expectedHead);
      targets.save(workDir, target, target);
      return target;
    },
    async pushPlan(input) {
      const { workDir, actionId } = input;
      const target = targets.read(input);
      return action(actionId, async (transfer) => {
        const r = await repo(workDir);
        const author = authors.get(r.root);
        const plan = await pushPlan(
          host,
          r,
          transfer,
          target.version,
          author?.head === target.head ? author?.email : undefined,
        );
        uploads.save(workDir, plan, plan);
        return plan;
      });
    },
    async push(input) {
      return action(input.actionId, (transfer) =>
        write(input.workDir, (r, verify) => push(host, r, uploads.read(input), transfer, verify)),
      );
    },
    async refreshPlan({ workDir }) {
      const { info } = await refreshPlan(host, await repo(workDir));
      updates.save(workDir, info, info);
      return info;
    },
    async refresh(input) {
      return action(input.actionId, (transfer) =>
        write(input.workDir, async (r, verify) => {
          const plan = updates.read(input);
          await refresh(host, r, plan.version, transfer, verify);
          const now = Date.now();
          refreshed.set(keyForRoot(r.root), now);
          return status(r, now);
        }),
      );
    },
    async branchPlan({ workDir, move }) {
      const plan = await branchPlan(host, await repo(workDir), move);
      moves.save(workDir, plan, plan);
      return plan;
    },
    async applyBranch(input) {
      return write(input.workDir, (r, verify) => applyBranch(host, r, moves.read(input), verify));
    },
    async create(input) {
      return make(input);
    },
    async clone(input) {
      return make(input);
    },
    async preparations({ workDir, copy }) {
      await trusted(workDir);
      const plans = await candidates(workDir, copy);
      for (const p of plans) preparation.save(workDir, p, p);
      return { candidates: plans };
    },
    async prepare(input) {
      const plan = preparation.read(input);
      if (plan.copy) fail("invalid_selection");
      return action(input.actionId, async ({ signal, progress }) => {
        const location = await discover(host, input.workDir);
        if (location && !location.allowed) fail("needs_root");
        return host.exclusive(location?.root ?? input.workDir, async () => {
          await trusted(input.workDir);
          progress("preparing");
          try {
            return await prepare(plan, input.workDir, signal);
          } finally {
            emit({ type: "changed", workDir: input.workDir });
          }
        });
      });
    },
    async cancel({ actionId }) {
      operations.get(actionId)?.abort();
      return { ok: true };
    },
  };
  function make(input: Input<"clone"> | Input<"create">) {
    return action(input.actionId, (t) => project(host, git, input, t));
  }
  function wrap<K extends keyof typeof handlers>(key: K) {
    const original = handlers[key];
    handlers[key] = ((input: Input<K>) => {
      if (closed) return Promise.reject(new ServiceError("cancelled"));
      const call = (original as (v: Input<K>) => Promise<unknown>)(input).catch((e: unknown) => {
        if (e instanceof ServiceError) throw e;
        if (e instanceof Error && e.message === "project_busy") fail("project_busy");
        if ((e as NodeJS.ErrnoException).code === "ENOSPC") fail("no_space");
        fail();
      });
      pending.add(call);
      const release = () => pending.delete(call);
      call.then(release, release);
      return call;
    }) as typeof original;
  }
  for (const key of Object.keys(handlers) as (keyof typeof handlers)[]) wrap(key);
  return {
    handlers,
    setupCopy,
    subscribe(listener: (event: GitEvent) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed = true;
      for (const controller of operations.values()) controller.abort();
      await Promise.allSettled([...pending]);
      listeners.clear();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    },
  } satisfies Service<typeof GitApi> & { setupCopy: typeof setupCopy };
}
