import { ForgeAccess, ForgeDetail, type ForgeScope, siteGitUrl } from "@olivercode/contracts";
import { z } from "zod";
import { once } from "../actions.ts";
import type { SiteDriver, Snapshot } from "../driver.ts";
import { fail, hash, key, type Records } from "../safety.ts";
import type { Connections } from "./connection.ts";
import { overall } from "./model.ts";

export function siteDriver(sites: Connections, store: Records): SiteDriver {
  type Session = Awaited<ReturnType<Connections["open"]>>;
  async function permissions({ api, request, site }: Session) {
    const { comment, ...access } = await api.access(request);
    return ForgeAccess.parse({
      ...access,
      methods: [],
      abilities: [
        "read",
        ...(comment && site.write && api.comment ? ["comment"] : []),
        ...(site.publish && siteGitUrl(site.repo) ? ["upload"] : []),
        ...(site.publish && comment && api.open && api.refs ? ["open"] : []),
      ],
    });
  }
  async function read(s: ForgeScope, number: number, signal?: AbortSignal): Promise<Snapshot> {
    const session = await sites.open(s, signal);
    const { api, request } = session;
    const access = await permissions(session);
    const p = await api.detail(request, number);
    if (p.number !== number) fail("invalid_response");
    for (const f of p.files)
      if (store.get("seen", key(s, number, p.head, f.path, f.fingerprint), z.boolean()))
        f.viewed = "local";
    const detail = ForgeDetail.parse({
      ...p,
      access,
      checks:
        p.incomplete.includes("runs") && p.checks === "none"
          ? "unknown"
          : p.runs.length
            ? overall(p.runs)
            : p.checks,
      additions: p.files.reduce((n, f) => n + f.additions, 0),
      deletions: p.files.reduce((n, f) => n + f.deletions, 0),
      checkedAt: Date.now(),
      reviewers: [],
      threads: [],
      commits: [],
      artifacts: [],
      stack: [],
      auto: false,
      queued: false,
      canPushBack: "unknown",
    });
    return { detail, refId: hash([p.id, p.timeline, p.runs]), messages: [] };
  }
  return {
    async connection(input) {
      const { account, repo } = sites.find({ repo: input.repo ?? fail() });
      if (input.host !== repo.host) fail("repo_mismatch");
      return {
        host: repo.host,
        active: account,
        selected: account,
        installed: true,
        accounts: [],
        api: "ok",
        git: "unknown",
      };
    },
    async verify(s, signal) {
      await sites.open(s, signal);
    },
    async capabilities(s) {
      return permissions(await sites.open(s));
    },
    async list(s) {
      const { api, request } = await sites.open(s);
      return { ...(await api.list(request, s.page)), checkedAt: Date.now() };
    },
    read,
    async selected(s) {
      const { detail: d } = await read(s, s.number);
      if (d.head !== s.head || d.base !== s.base) fail("stale_plan");
      return d;
    },
    async observe(s, n, signal) {
      const { detail: d } = await read(s, n, signal);
      return {
        feedback: hash(d.timeline),
        decision: d.review,
        state: d.state,
        checks: d.checks,
        head: d.head,
        conflict: d.mergeable === "conflict",
      };
    },
    async write(s, a, snapshot, signal) {
      if (a.kind === "view") {
        store.put("seen", key(s, a.number, a.head, a.path, a.fingerprint), a.viewed ? true : null);
        return "done";
      }
      if (a.kind !== "comment") return fail("unsupported");
      const { api, request, site } = await sites.open(s, signal);
      if (!site.write || !api.comment) fail("forbidden");
      const post = api.comment;
      return once(
        store,
        key(s, "post", hash(a)),
        async () => {
          await post(request, a.number, a.body);
          return "done" as const;
        },
        async () => {
          const { detail: d } = await read(s, a.number, signal);
          return d.timeline.some(
            (m) =>
              m.author === s.account &&
              m.body === a.body &&
              !snapshot.detail.timeline.some((x) => x.id === m.id),
          )
            ? ("done" as const)
            : ("unknown" as const);
        },
      );
    },
    async respond() {
      return fail("unsupported");
    },
    async commit() {
      return fail("unsupported");
    },
    async log() {
      return fail("unsupported");
    },
  };
}
