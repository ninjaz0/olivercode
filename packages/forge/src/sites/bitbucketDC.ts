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
export function bitbucketDC({ site, owner, name }: Repo): Provider {
  if (owner.includes("/")) fail("invalid_request");
  const project = `/projects/${enc(owner)}/repos/${enc(name)}`,
    list = `${project}/pull-requests`;
  const branch = (r: Row) => required(r.displayId ?? r.id).replace(/^refs\/heads\//, "");
  function pull(p: Row) {
    const base = obj(p.toRef),
      head = obj(p.fromRef);
    return summary({
      number: Number(p.id),
      id: required(p.id),
      title: str(p.title),
      author: actor(obj(p.author).user),
      head: required(head.latestCommit),
      base: required(base.latestCommit),
      headBranch: branch(head),
      baseBranch: branch(base),
      state: state(p.state),
      updatedAt: at(p.updatedDate),
      draft: p.draft === true,
    });
  }
  return {
    base: `${site.origin}/rest/api/latest`,
    headers: (secret) => ({ Authorization: `Bearer ${secret}` }),
    async user(c) {
      // This route requires a logged-in user. Older installations omit the username
      // header. Bind those to this immutable, single-token connection instead.
      const result = obj(await c("/profile/recent/repos?limit=1"));
      if (!Array.isArray(result.values)) fail("login_required");
      return str(result.activeUser) || `bb-${site.id.slice(0, 8)}`;
    },
    async access(c) {
      const p = obj(await c(project));
      return { id: required(p.id), private: p.public !== true, comment: true };
    },
    async list(c, page) {
      const data = obj(await c(`${list}?state=ALL&limit=20&start=${(page - 1) * 20}`));
      return { pulls: rows(data.values).map(pull), more: data.isLastPage === false };
    },
    async detail(c, n) {
      const url = `${list}/${n}`,
        p = obj(await c(url)),
        row = pull(p);
      const more = await extras(
        async () =>
          rows(obj(await c(`${url}/changes?limit=100`)).values).map((f) =>
            file(obj(f.path).toString, obj(f.srcPath).toString),
          ),
        async () =>
          rows(obj(await c(`${url}/activities?limit=100`)).values)
            .filter((v) => v.comment)
            .map((v) => {
              const item = obj(v.comment);
              return note(item.id, item.author, item.text, item.createdDate);
            }),
        async () =>
          rows(obj(await c(`${project}/commits/${row.head}/builds?limit=100`)).values).map((v, i) =>
            run(i, v.name, v.state),
          ),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${site.origin + url}/overview`,
        body: str(p.description),
        mergeable: "unknown",
      };
    },
    async comment(c, n, body) {
      required(obj(await c(`${list}/${n}/comments`, { text: body })).id);
    },
  };
}
