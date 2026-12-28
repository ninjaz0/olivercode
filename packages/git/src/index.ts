import { randomUUID } from "node:crypto";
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
import { type Access, connection } from "./access.ts";
import { autoKey, update } from "./automatic.ts";
import { applyBranch, branchPlan } from "./branch.ts";
import { changes, file } from "./changes.ts";
import { commit, commitPlan, preview } from "./commit.ts";
import { machineSettings } from "./machine.ts";

export { desktopMachine } from "./machine.ts";

import { inspect } from "./inspect.ts";
import { submodules, writingContext } from "./metadata.ts";
import { candidates, prepare } from "./prepare.ts";
import { fail, Git, type GitEvent, type Input, same } from "./process.ts";
import { project } from "./projects.ts";
import { pullSource } from "./pull.ts";
import {
  address,
  destination,
  fetchStart,
  lastUpload,
  push,
  pushPlan,
  pushTarget,
  refresh,
  refreshPlan,
  startPlan,
  type Transfer,
  verifyUpload,
} from "./remote.ts";
import { replaySource } from "./replay.ts";
import { branches, commits, discover, type Host, type Repo, repository, status } from "./repo.ts";
import { LocalState } from "./state.ts";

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
  const state = new LocalState(host.dataDir);
  const git = new Git(host.gitPath, home, state);
  const listeners = new Set<(event: GitEvent) => void>();
  const operations = new Map<string, AbortController>();
  const pending = new Set<Promise<unknown>>();
  const views = new Plans<{ stamp: string; view: Awaited<ReturnType<typeof changes>> }>();
  const commitsToMake = new Plans<Awaited<ReturnType<typeof commitPlan>>>();
  const targets = new Plans<Awaited<ReturnType<typeof pushTarget>>>();
  const uploads = new Plans<{ plan: GitPushPlan; access?: Access }>();
  const pins = await realpath(await mkdtemp(join(tmpdir(), "olivercode-hosts-")));
  const connections = new Plans<Awaited<ReturnType<typeof connection>>>();
  const starts = new Plans<Awaited<ReturnType<typeof startPlan>>>();
  const attempts = new Map<string, { at: number; skipped?: string; running?: boolean }>();
  const updates = new Plans<Version & { url: string }>();
  const modules = new Plans<Awaited<ReturnType<typeof submodules>>[number]>();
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
  const read = async <T>(dir: string, fn: (r: Repo) => Promise<T>) =>
    inspect(await repository(host, git, dir, true), fn);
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
  async function claim(url: string, access: Input<"clone">["access"]) {
    if (!access) return;
    const checked = await address(host, url);
    const offer = connections.read({ ...access, workDir: checked.url });
    if (offer.url !== checked.url) fail("stale_plan");
    return offer.grant(access.choice);
  }
  async function report(r: Repo, result: ReturnType<typeof status>) {
    const info = await result;
    return {
      ...info,
      autoSkipped: attempts.get(keyForRoot(r.root))?.skipped,
      lastUpload: await lastUpload(host, r, info),
    };
  }
  const handlers: Handlers<typeof GitApi> = {
    async connection({ url, actionId }) {
      return action(actionId, async (transfer) => {
        const offer = await connection(host, git, url, transfer, pins);
        connections.save(offer.url, offer.info, offer);
        return offer.info;
      });
    },
    async permissions() {
      return { permissions: state.permissions() };
    },
    async revoke({ id }) {
      state.revoke(id);
      return { ok: true };
    },
    async status({ workDir }) {
      const location = await discover(host, workDir);
      if (!location) return { kind: "folder" };
      if (!location.allowed) return { kind: "needs_root", root: location.root };
      return read(workDir, (r) => report(r, status(r, refreshed.get(keyForRoot(location.root)))));
    },
    async remotes({ workDir }) {
      const r = await repository(host, git, workDir, true);
      const remotes = [];
      for (const [key, urls] of r.settings) {
        const name = /^remote\.([\w][\w.-]*)\.url$/.exec(key)?.[1];
        if (!name || urls.length !== 1 || !urls[0]) continue;
        const dest = await address(host, urls[0]).catch(() => undefined);
        if (dest) remotes.push({ name, url: dest.url });
      }
      return { remotes };
    },
    async writingContext(input) {
      return read(input.workDir, (r) => writingContext(r, input));
    },
    async submodules({ workDir }) {
      const plans = await read(workDir, (r) => submodules(host, r));
      for (const plan of plans) if (!plan.info.exists) modules.save(workDir, plan.info, plan);
      return { modules: plans.map((p) => p.info) };
    },
    async downloadModule(input) {
      const { workDir, actionId } = input;
      const { info, parent, name, empty } = modules.read(input);
      const verify = async () => {
        const plans = await read(workDir, (r) => submodules(host, r));
        if (!plans.some((p) => p.info.version === info.version && !p.info.exists))
          fail("stale_plan");
      };
      return action(actionId, async (transfer) => {
        transfer.access = await claim(info.url, input.access);
        await project(
          host,
          git,
          { parent, name, url: info.url, actionId, depth: input.depth },
          transfer,
          undefined,
          {
            commit: info.commit,
            empty,
            verify,
          },
        );
        emit({ type: "changed", workDir });
        return { ok: true as const };
      });
    },
    async branches(input) {
      return read(input.workDir, (r) => branches(r, input));
    },
    async commits(input) {
      return read(input.workDir, (r) => commits(r, input));
    },
    async changes({ workDir, source }) {
      return read(workDir, async (r) => {
        const view = await changes(r, source);
        views.save(
          workDir,
          { planId: view.info.viewId, version: r.stamp },
          { stamp: r.stamp, view },
        );
        return view.info;
      });
    },
    async file({ workDir, viewId, path }) {
      return read(workDir, async (r) => {
        const { view } = views.read({ workDir, planId: viewId, version: r.stamp }, false);
        const entry = view.entries.get(path);
        if (!entry) fail("invalid_selection");
        return file(r, entry);
      });
    },
    async commitPlan(input) {
      const r = await repo(input.workDir);
      const plan = await commitPlan(host, r, input);
      state.plan(r.key, "commit", plan.info, plan.info.files.length);
      commitsToMake.save(input.workDir, plan.info, plan);
      return plan.info;
    },
    async commitFile(input) {
      const plan = commitsToMake.read(input, false);
      return preview(await repo(input.workDir), plan, input.pick);
    },
    async commit(input) {
      return action(input.actionId ?? randomUUID(), (transfer) =>
        write(input.workDir, async (r, verify) => {
          const plan = commitsToMake.read(input);
          const receipt = await commit(host, r, plan, input, verify, transfer).catch(
            (error: unknown) => {
              state.failed(plan.info.planId);
              throw error;
            },
          );
          try {
            state.finish(plan.info.planId, receipt.indexState === "synced" ? "saved" : "check");
          } catch {
            return {
              ...receipt,
              indexState: "check" as const,
              checkPaths: input.picks.map((p) => p.path),
            };
          }
          const email = input.author?.email ?? r.author?.email;
          if (email) authors.set(r.root, { email, head: receipt.committedOid });
          if (input.author && (!r.author || r.savedAuthor) && host.saveAuthor) {
            try {
              await host.saveAuthor(input.author);
            } catch {
              return { ...receipt, authorSaveFailed: true };
            }
          }
          return receipt;
        }),
      );
    },
    async pushTarget({ workDir, expectedHead }) {
      const target = await pushTarget(host, await repo(workDir), expectedHead);
      targets.save(workDir, target, target);
      return target;
    },
    async checkUpload(input) {
      const target = targets.read(input);
      return action(input.actionId, (transfer) =>
        write(input.workDir, async (r) => {
          transfer.access = await claim(target.url, input.access);
          return verifyUpload(host, r, target, transfer);
        }),
      );
    },
    async pushPlan(input) {
      const { workDir, actionId } = input;
      const target = targets.read(input);
      return action(actionId, async (transfer) => {
        const r = await repo(workDir);
        transfer.access = await claim(target.url, input.access);
        const author = authors.get(r.root);
        const plan = await pushPlan(
          host,
          r,
          transfer,
          target.version,
          author?.head === target.head ? author?.email : undefined,
        );
        state.plan(r.key, "push", plan, plan.commits.length, destination(plan));
        uploads.save(workDir, plan, { plan, access: transfer.access });
        return plan;
      });
    },
    async push(input) {
      return action(input.actionId, (transfer) =>
        write(input.workDir, async (r, verify) => {
          const { plan, access } = uploads.read(input);
          const receipt = await push(
            host,
            r,
            plan,
            { ...transfer, access },
            verify,
            input.hookChoice,
          ).catch((error: unknown) => {
            state.failed(plan.planId);
            throw error;
          });
          try {
            state.finish(plan.planId, receipt.outcome);
          } catch {
            return { head: receipt.head, outcome: "unknown" as const };
          }
          return receipt;
        }),
      );
    },
    async refreshPlan({ workDir }) {
      const r = await repo(workDir),
        plan = await refreshPlan(host, r);
      const { info } = plan;
      updates.save(workDir, info, info);
      return { ...info, autoKey: same(workDir, r.root) ? await autoKey(r, plan) : undefined };
    },
    async startPlan({ workDir, remoteRef }) {
      const r = await repo(workDir);
      if (!same(workDir, r.root)) fail("needs_root");
      const plan = await startPlan(host, r, remoteRef);
      starts.save(workDir, plan.info, plan);
      return plan.info;
    },
    async fetchStart(input) {
      return action(input.actionId, (transfer) =>
        write(input.workDir, async (r, verify) => {
          const plan = starts.read(input);
          transfer.access = await claim(plan.to.url, input.access);
          return fetchStart(host, r, plan, transfer, verify);
        }),
      );
    },
    async autoUpdate({ workDir, background }) {
      const prefs = host.preferences?.(workDir);
      if (!prefs?.autoKey) return { result: "off" };
      const key = keyForRoot(workDir),
        last = attempts.get(key);
      const minutes = background ? (prefs.backgroundInterval ?? 30) : (prefs.interval ?? 5);
      if (last && (last.running || Date.now() - last.at < minutes * 60000))
        return { result: "waiting" };
      attempts.set(key, { at: Date.now(), running: true });
      let result = "git_failed";
      try {
        result = await action(randomUUID(), (transfer) =>
          write(workDir, async (r, verify) => {
            if (!same(r.root, workDir)) fail("needs_root");
            return update(host, r, transfer, pins, verify);
          }),
        );
        refreshed.set(key, Date.now());
      } catch (e) {
        result =
          e instanceof ServiceError
            ? e.code
            : e instanceof Error && e.message === "project_busy"
              ? "project_busy"
              : "git_failed";
      } finally {
        attempts.set(key, {
          at: Date.now(),
          skipped: ["updated", "up_to_date"].includes(result) ? undefined : result,
        });
        emit({ type: "changed", workDir });
      }
      return { result };
    },
    async refresh(input) {
      return action(input.actionId, (transfer) =>
        write(input.workDir, async (r, verify) => {
          const plan = updates.read(input);
          transfer.access = await claim(plan.url, input.access);
          await refresh(host, r, plan.version, transfer, verify);
          const now = Date.now();
          refreshed.set(keyForRoot(r.root), now);
          attempts.set(keyForRoot(r.root), { at: now });
          return report(r, status(r, now));
        }),
      );
    },
    async branchPlan({ workDir, move }) {
      const plan = await branchPlan(host, await repo(workDir), move);
      moves.save(workDir, plan, plan);
      return plan;
    },
    async applyBranch(input) {
      return write(input.workDir, (r, verify) =>
        report(r, applyBranch(host, r, moves.read(input), verify, input.confirmUnmerged)),
      );
    },
    async create(input) {
      return make(input);
    },
    async clone(input) {
      return make(input);
    },
    async preparations({ workDir, copy }) {
      await trusted(workDir);
      const plans = await candidates(workDir, copy, !copy && !!(await host.copyOwner(workDir)));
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
          if (plan.layout === "remove" && !(await host.copyOwner(input.workDir)))
            fail("invalid_copy");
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
    return action(input.actionId, async (t) => {
      if ("url" in input) t.access = await claim(input.url, input.access);
      const settings = await machineSettings(git, host.machine);
      return project(host, git.configured(settings), input, t, settings.get("init.defaultbranch"));
    });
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
    preparePull: pullSource(host, git, pins),
    prepareReplay: replaySource(host, git, pins),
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
      state.close();
      await rm(pins, { recursive: true, force: true, maxRetries: 3 });
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    },
  } satisfies Service<typeof GitApi> & {
    setupCopy: typeof setupCopy;
    preparePull: ReturnType<typeof pullSource>;
    prepareReplay: ReturnType<typeof replaySource>;
  };
}
