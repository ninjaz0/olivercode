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
export function bitbucket({ site, owner, name }: Repo): Provider {
  if (owner.includes("/") || site.origin !== "https://bitbucket.org") fail("invalid_url");
  const path = `${enc(owner)}/${enc(name)}`,
    project = `/repositories/${path}`,
    list = `${project}/pullrequests`;
  function pull(p: Row) {
    const base = obj(p.destination),
      head = obj(p.source);
    return summary({
      number: Number(p.id),
      id: required(p.id),
      title: str(p.title),
      author: actor(p.author),
      head: required(obj(head.commit).hash),
      base: required(obj(base.commit).hash),
      headBranch: required(obj(head.branch).name),
      baseBranch: required(obj(base.branch).name),
      state: state(p.state),
      updatedAt: at(p.updated_on),
      draft: p.draft === true,
    });
  }
  return {
    base: "https://api.bitbucket.org/2.0",
    headers: (secret) => ({
      Authorization: secret.includes(":")
        ? `Basic ${Buffer.from(secret).toString("base64")}`
        : `Bearer ${secret}`,
    }),
    async user(c) {
      const user = obj(await c("/user"));
      return required(user.uuid ?? user.account_id ?? user.username).replace(/[{}]/g, "");
    },
    async access(c) {
      const p = obj(await c(project));
      return {
        id: required(p.uuid),
        private: p.is_private !== false,
        defaultBranch: str(obj(p.mainbranch).name) || undefined,
        comment: true,
      };
    },
    async list(c, page) {
      const data = obj(
        await c(
          `${list}?state=OPEN&state=MERGED&state=DECLINED&sort=-updated_on&pagelen=20&page=${page}`,
        ),
      );
      return { pulls: rows(data.values).map(pull), more: !!data.next };
    },
    async detail(c, n) {
      const url = `${list}/${n}`,
        p = obj(await c(url)),
        row = pull(p);
      const more = await extras(
        async () =>
          rows(obj(await c(`${project}/diffstat/${row.base}..${row.head}?pagelen=100`)).values).map(
            (f) =>
              file(
                obj(f.new).path ?? obj(f.old).path,
                obj(f.old).path,
                undefined,
                f.lines_added,
                f.lines_removed,
              ),
          ),
        async () =>
          rows(obj(await c(`${url}/comments?pagelen=100`)).values)
            .filter((v) => !v.deleted)
            .map((v) => note(v.id, v.user, obj(v.content).raw, v.created_on)),
        async () =>
          rows(obj(await c(`${url}/statuses?pagelen=100`)).values).map((v, i) =>
            run(i, v.name, v.state),
          ),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${site.origin}/${path}/pull-requests/${n}`,
        body: str(p.description),
        mergeable: "unknown",
      };
    },
    async comment(c, n, body) {
      required(obj(await c(`${list}/${n}/comments`, { content: { raw: body } })).id);
    },
  };
}
