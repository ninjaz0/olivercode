import { fail } from "../safety.ts";
import {
  actor,
  at,
  enc,
  extras,
  file,
  note,
  obj,
  overall,
  type Provider,
  type Repo,
  type Row,
  required,
  rows,
  run,
  state,
  str,
  summary,
} from "./model.ts";

export function gitea({ site, owner, name }: Repo): Provider {
  if (owner.includes("/")) fail("invalid_request");
  const path = `${enc(owner)}/${enc(name)}`,
    project = `/repos/${path}`,
    list = `${project}/pulls`;
  function pull(p: Row) {
    const base = obj(p.base),
      head = obj(p.head);
    return summary({
      number: Number(p.number),
      id: required(p.id),
      title: str(p.title),
      author: actor(p.user),
      head: required(head.sha),
      base: required(base.sha),
      headBranch: required(head.ref),
      baseBranch: required(base.ref),
      state: p.merged ? "merged" : state(p.state),
      updatedAt: at(p.updated_at),
      draft: p.draft === true,
      labels: rows(p.labels).map((x) => str(x.name)),
    });
  }
  return {
    base: `${site.origin}/api/v1`,
    headers: (secret) => ({ Authorization: `token ${secret}` }),
    async user(c) {
      return required(obj(await c("/user")).login);
    },
    async access(c) {
      const p = obj(await c(project));
      return {
        id: required(p.id),
        private: p.private !== false,
        defaultBranch: str(p.default_branch) || undefined,
        comment: p.has_pull_requests !== false,
      };
    },
    async list(c, page) {
      const data = rows(await c(`${list}?state=all&sort=recentupdate&limit=20&page=${page}`));
      return { pulls: data.map(pull), more: data.length === 20 };
    },
    async detail(c, n) {
      const url = `${list}/${n}`,
        p = obj(await c(url)),
        row = pull(p);
      const more = await extras(
        async () =>
          rows(await c(`${url}/files?limit=100`)).map((f) =>
            file(f.filename, f.previous_filename, f.patch, f.additions, f.deletions),
          ),
        async () =>
          rows(await c(`${project}/issues/${n}/comments?limit=100`)).map((v) =>
            note(v.id, v.user, v.body, v.created_at),
          ),
        async () =>
          rows(obj(await c(`${project}/commits/${row.head}/status`)).statuses).map((v, i) =>
            run(i, v.context, v.status ?? v.state),
          ),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${site.origin}/${path}/pulls/${n}`,
        body: str(p.body),
        mergeable: p.mergeable === true ? "clean" : "unknown",
      };
    },
    async comment(c, n, body) {
      required(obj(await c(`${project}/issues/${n}/comments`, { body })).id);
    },
  };
}
