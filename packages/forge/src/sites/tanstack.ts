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
  required,
  run,
  str,
} from "./model.ts";
export function tanstack({ site, owner, name }: Repo): Provider {
  if (owner.includes("/") || site.origin !== "https://source.tanstack.com") fail("invalid_url");
  const slug = `${enc(owner)}/${enc(name)}`,
    root = `/repos/${slug}`,
    list = `${root}/pulls`;
  return {
    cli: "src",
    base: `${site.origin}/api/v1`,
    headers: (secret) => ({ Authorization: `Bearer ${secret}` }),
    async user(c) {
      return login(await c("/user"));
    },
    async access(c) {
      return project(await c(root), true);
    },
    async list(c, page) {
      let data = obj(await c(`${list}?state=all`));
      for (let i = 1; i < page; i++) {
        if (!data.next) return { pulls: [], more: false };
        data = obj(await c(`${list}?state=all&cursor=${enc(required(data.next))}`));
      }
      const pulls = [];
      for (const row of collection(data)) {
        if (!row.head || !row.headSha) continue;
        const p = row.baseSha
          ? row
          : unwrap(await c(`${list}/${Number(row.number)}`), "pull", "pullRequest");
        pulls.push(hosted(p));
      }
      return { pulls, more: !!data.next };
    },
    async detail(c, n) {
      const path = `${list}/${n}`,
        p = unwrap(await c(path), "pull", "pullRequest"),
        row = hosted(p);
      const more = await extras(
        async () =>
          collection(await c(`${path}/files`), "files").map((f) =>
            file(f.path ?? f.newPath, f.oldPath, f.patch, f.additions, f.deletions),
          ),
        async () =>
          collection(await c(`${root}/issues/${n}`), "timeline")
            .filter((v) => v.body && (!v.kind || v.kind === "comment"))
            .map((v) => note(v.id, v.author ?? v.user, v.body, v.createdAt)),
        async () =>
          collection(await c(`${path}/checks`), "checks").map((v, i) =>
            run(i, v.name, v.conclusion ?? v.status ?? v.state),
          ),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${site.origin}/${slug}/pulls/${n}`,
        body: str(p.body ?? p.description),
        mergeable: p.mergeable === true ? "clean" : "unknown",
      };
    },
    async comment(c, n, body) {
      const reply = await c(`${root}/issues/${n}/comments`, { body });
      required(unwrap(reply, "comment").id);
    },
  };
}
