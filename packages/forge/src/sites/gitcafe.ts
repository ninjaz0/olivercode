import { fail } from "../safety.ts";
import { collection, hosted, login, project, unwrap } from "./hosted.ts";
import {
  enc,
  extras,
  file,
  note,
  obj,
  overall,
  type Provider,
  type Repo,
  run,
  str,
} from "./model.ts";
export function gitcafe({ site, owner, name }: Repo): Provider {
  if (owner.includes("/")) fail("invalid_request");
  const slug = `${enc(owner)}/${enc(name)}`,
    root = `/repos/${slug}`,
    list = `${root}/pulls`;
  return {
    cli: "cafe",
    base: `${site.origin}/api`,
    headers: (secret) => ({ Authorization: `Bearer ${secret}` }),
    async user(c) {
      return login(await c("/auth/principal"));
    },
    async access(c) {
      return project(await c(root));
    },
    async list(c, page) {
      const data = await c(`${list}?state=all&limit=20&page=${page}`);
      const pulls = [];
      for (const row of collection(data, "pulls", "pullRequests")) {
        const p =
          row.headSha || row.headOid
            ? row
            : unwrap(await c(`${list}/${Number(row.number)}`), "pull", "pullRequest");
        pulls.push(hosted(p));
      }
      return { pulls, more: !!obj(data).hasMore };
    },
    async detail(c, n) {
      const path = `${list}/${n}`,
        p = unwrap(await c(path), "pull", "pullRequest"),
        row = hosted(p);
      const more = await extras(
        async () =>
          collection(await c(`${path}/files`), "files").map((f) =>
            file(f.path ?? f.filename, f.oldPath, f.patch, f.additions, f.deletions),
          ),
        async () =>
          collection(await c(`${path}/comments/`), "comments").map((v) =>
            note(v.id, v.author ?? v.user, v.body ?? v.text, v.createdAt),
          ),
        async () =>
          collection(await c(`${root}/actions/runs`), "runs")
            .filter((v) => (v.headSha ?? v.headOid ?? v.sha) === row.head)
            .map((v, i) => run(i, v.name, v.conclusion ?? v.status)),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${site.origin}/${slug}/pull/${n}`,
        body: str(p.body ?? p.description),
        mergeable: "unknown",
      };
    },
  };
}
