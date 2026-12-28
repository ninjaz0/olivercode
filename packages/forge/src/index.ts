import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  ForgeApi,
  ForgeDraft,
  type ForgeDriver,
  ForgePlan,
  type ForgeReceipt,
  forgeLayers,
  type GitHubRequest,
  type GitPushPlan,
  type Handlers,
  type Service,
} from "@olivercode/contracts";
import { z } from "zod";
import { check, type Edit, edits, stamp } from "./actions.ts";
import { createCli } from "./cli.ts";
import { github } from "./github.ts";
import { links } from "./links.ts";
import { type Host, local, taskFor } from "./local.ts";
import {
  codeOf,
  type Event,
  fail,
  hash,
  type Input,
  identify,
  key,
  match,
  Plans,
  Records,
  verifyText,
} from "./safety.ts";

export type { GitHubOperation, GitHubRequest } from "@olivercode/contracts";
export { createGitHubRequest } from "./issues.ts";
export type { Host } from "./local.ts";

const version = (x: { number: number; head: string; base: string }) => ({
  number: x.number,
  head: x.head,
  base: x.base,
});
const draftKey = (s: Input<"draft">) => key(s, s.kind, s.number, s.head, s.base);
const views = ForgeApi.methods.views.output.shape.views;
function layers(a: Edit): Edit[] {
  if (a.kind !== "stack") return [a];
  return a.layers.map((x) =>
    a.operation === "auto" || a.operation === "merge"
      ? { ...x, kind: a.operation, method: a.method }
      : { ...x, kind: a.operation },
  );
}
export async function createForge(options: Host) {
  await mkdir(options.dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(options.dir)).isDirectory()) fail("unsafe_path");
  // On macOS the system temporary directory starts with /var, a link to /private/var.
  const host = { ...options, dir: await realpath(options.dir) };
  const db = await lstat(join(host.dir, "forge.sqlite")).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (db && (!db.isFile() || db.nlink !== 1)) fail("unsafe_path");
  const store = new Records(join(host.dir, "forge.sqlite"));
  const cli = createCli(host, store),
    gh = github(cli, store),
    projects = local(host, cli, gh, store);
  const listeners = new Set<(event: Event) => void>();
  const emit = (event: Event) => {
    for (const fn of listeners) fn(event);
  };
  const tasks = links(host, gh, store, emit);
  const writes = edits(cli, gh, store);
  const plans = new Plans<{ input: Input<"plan">; transfer?: GitPushPlan }>();
  const preparing = new Map<string, AbortController>();
  let revision = 0,
    closed = false;
  const running = new Map<string, AbortController>();
  async function exclusive<T>(id: string, fn: (signal: AbortSignal) => Promise<T>) {
    if (closed || running.size) fail("busy");
    const ac = new AbortController();
    running.set(id, ac);
    try {
      return await fn(ac.signal);
    } finally {
      running.delete(id);
      revision++;
    }
  }
  async function inspect(input: Input<"plan">, signal?: AbortSignal, retained?: GitPushPlan) {
    const { repo, account, action: a } = input;
    const s = { repo, account };
    const epoch = revision;
    verifyText(input);
    await cli.verify(s, signal);
    if (!("number" in a)) {
      const p = await projects.prepare(s, a, input, signal, retained);
      verifyText(p.preview.hooks);
      return { preview: p.preview, version: hash([epoch, p.version]), local: p };
    }
    const snapshot = await gh.read(s, a.number, signal),
      d = snapshot.detail;
    if (d.head !== a.head || d.base !== a.base) fail("stale_plan");
    let taskStamp: unknown;
    if (a.kind === "copy") {
      const t = await taskFor(host, a.taskId);
      const target = await projects.target({ taskId: t.taskId });
      if (!match(target.repo, repo)) fail("repo_mismatch");
      taskStamp = [t.projectDir, t.workDir, t.turnId, target.head];
    }
    if (a.kind === "stack") {
      const targets = forgeLayers(d.stack, a.number, a.operation);
      if (!targets.length || hash(a.layers.map(version)) !== hash(targets.map(version)))
        fail("stale_plan");
    }
    const items = [];
    for (const edit of layers(a)) {
      const value = edit.number === a.number ? snapshot : await gh.read(s, edit.number, signal);
      check(s, edit, value.detail);
      items.push({ edit, value });
    }
    const preview = {
      repo,
      account,
      action: a,
      branch: d.headBranch,
      baseBranch: d.baseBranch,
      base: d.base,
      private: d.access.private,
      commits: [],
      sensitive: [],
      source: d.source,
      canPushBack: d.canPushBack,
      localOnly:
        a.kind === "view" &&
        (!d.access.abilities.includes("view") ||
          d.files.some((x) => x.path === a.path && x.viewed === "unknown")),
    };
    return {
      preview,
      version: hash([epoch, preview, taskStamp, items.map((x) => stamp(x.value))]),
      items,
    };
  }
  async function perform(input: Input<"execute">, signal: AbortSignal): Promise<ForgeReceipt> {
    const { input: stored, transfer } = plans.take(input),
      { repo, account, action: a } = stored,
      s = { repo, account };
    if (a.kind === "publish" && a.public && !input.confirmPublic) fail("confirmation_required");
    const current = await inspect(stored, signal, transfer);
    if (current.version !== input.version || signal.aborted) fail("stale_plan");
    if (current.preview.sensitive.length && !input.checkedSensitive) fail("confirmation_required");
    let result: ForgeReceipt;
    if (!("number" in a) && current.local)
      result = await projects.execute(s, a, current.local, input, signal);
    else if (a.kind === "copy") result = await projects.copy(s, a, signal);
    else if (current.items) {
      const finished: NonNullable<ForgeReceipt["layers"]> = [];
      for (const { edit, value } of current.items) {
        try {
          const fresh = a.kind === "stack" ? await gh.read(s, edit.number, signal) : value;
          if (stamp(fresh) !== stamp(value)) fail("stale_plan");
          const outcome = await writes(s, edit, fresh, signal);
          finished.push({ number: edit.number, outcome });
          if (outcome === "unknown") break;
        } catch (e) {
          if (!finished.length) throw e;
          break;
        }
      }
      if (a.kind === "stack")
        return {
          outcome:
            finished.length === current.items.length &&
            !finished.some((x) => x.outcome === "unknown")
              ? "done"
              : "unknown",
          layers: finished,
        };
      result = { outcome: finished[0]?.outcome ?? "unknown", number: finished[0]?.number };
    } else return fail();
    if (result.number && (a.kind === "open" || a.kind === "copy")) {
      const taskId = result.taskId ?? a.taskId;
      result.linked = await tasks.link({ ...s, number: result.number, taskId }).then(
        () => true,
        () => false,
      );
    }
    return result;
  }
  const handlers: Handlers<typeof ForgeApi> = {
    target: projects.target,
    async connection(input) {
      const status = await cli.connection(input);
      if (status.api === "ok" && input.repo && status.active) {
        const s = { repo: input.repo, account: status.active };
        const previous = store.get(
          "upload",
          key(s),
          z.object({ git: z.enum(["verified", "unknown", "denied"]), at: z.number() }),
        );
        if (previous && Date.now() - previous.at < 3600000) status.git = previous.git;
        try {
          status.access = await gh.capabilities(s);
        } catch (e) {
          if (codeOf(e) === "account_mismatch") status.api = "mismatch";
          else if (codeOf(e) === "rate_limited") status.api = "limited";
          else if (codeOf(e) !== "not_found")
            status.api = codeOf(e) === "forbidden" ? "denied" : "offline";
        }
      }
      return status;
    },
    setupPlan: cli.setupPlan,
    setup: (input) =>
      exclusive(input.actionId, async (signal) => {
        const r = await cli.setup(input, signal, (code) =>
          emit({ type: "device", code, actionId: input.actionId }),
        );
        emit({ type: "account", host: r.host });
        return r;
      }),
    select: (input) =>
      exclusive(randomUUID(), async () => {
        await cli.select(input);
        emit({ type: "account", host: input.repo.host });
        return { ok: true as const };
      }),
    async cancel({ actionId }) {
      running.get(actionId)?.abort();
      preparing.get(actionId)?.abort();
      return { ok: true };
    },
    list: (s) => gh.list(s),
    async detail(s) {
      const d = (await gh.read(s, s.number)).detail;
      tasks.update(s, d);
      return d;
    },
    commit: gh.commit,
    log: gh.log,
    async plan(raw) {
      const input = structuredClone(ForgeApi.methods.plan.input.parse(raw));
      const id = input.actionId ?? randomUUID();
      if (closed || preparing.has(id)) fail("busy");
      const controller = new AbortController();
      preparing.set(id, controller);
      try {
        const p = await inspect(input, controller.signal);
        if (controller.signal.aborted) fail("cancelled");
        return ForgePlan.parse({
          ...p.preview,
          ...plans.add({ input, transfer: p.local?.transfer }, p.version),
        });
      } finally {
        preparing.delete(id);
      }
    },
    execute: (input) => exclusive(input.actionId, (signal) => perform(input, signal)),
    async views(s) {
      return { views: store.get("views", key(s), views) ?? [] };
    },
    async saveView(s) {
      const k = key(s),
        list = (store.get("views", k, views) ?? []).filter((v) => v.name !== s.name);
      if (s.filter) list.push({ name: s.name, filter: s.filter });
      if (list.length > 50) fail("too_large");
      store.put("views", k, list);
      return { ok: true };
    },
    async draft(s) {
      return { draft: store.get("draft", draftKey(s), ForgeDraft) };
    },
    async saveDraft(s) {
      verifyText(s);
      store.put("draft", draftKey(s), s.draft);
      return { ok: true };
    },
    async links() {
      return { links: tasks.all() };
    },
    async link(input) {
      await tasks.link(input, input.remove);
      return { ok: true };
    },
    async watch(input) {
      await tasks.watch(input);
      return { ok: true };
    },
    assist: tasks.assist,
  };
  const driver: ForgeDriver = {
    identify,
    capabilities: gh.capabilities,
    read: async (s, n) => (await gh.read(s, n)).detail,
    write(plan, signal) {
      return exclusive(plan.planId, (own) =>
        perform(
          { planId: plan.planId, version: plan.version, actionId: plan.planId },
          AbortSignal.any([own, signal]),
        ),
      );
    },
  };
  const service: Service<typeof ForgeApi> = {
    handlers,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async close() {
      if (closed) return;
      closed = true;
      tasks.close();
      listeners.clear();
      for (const ac of running.values()) ac.abort();
      for (const ac of preparing.values()) ac.abort();
      store.close();
    },
  };
  const request: GitHubRequest = (scope, input, signal) =>
    input.method === "GET"
      ? cli.request(scope, input, signal)
      : exclusive(randomUUID(), (own) =>
          cli.request(scope, input, signal ? AbortSignal.any([own, signal]) : own),
        );
  return { ...service, driver, request };
}
