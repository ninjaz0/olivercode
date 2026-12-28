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

export function azurePath({ site, owner }: Repo) {
  const [org, project, rest] = owner.split("/");
  if (!org || !project || rest || site.origin !== "https://dev.azure.com") fail("invalid_url");
  return { org: enc(org), project: `/${enc(project)}` };
}
export function azure(repo: Repo): Provider {
  const { org, project } = azurePath(repo);
  const slug = enc(repo.name),
    root = `${project}/_apis/git/repositories/${slug}`,
    list = `${root}/pullrequests`;
  const version = "?api-version=7.1";
  const branch = (v: unknown) => required(v).replace(/^refs\/heads\//, "");
  function pull(p: Row) {
    const reviewers = rows(p.reviewers);
    return summary({
      number: Number(p.pullRequestId),
      id: required(p.pullRequestId),
      title: str(p.title),
      author: actor(p.createdBy),
      head: required(obj(p.lastMergeSourceCommit).commitId),
      base: required(obj(p.lastMergeTargetCommit).commitId),
      headBranch: branch(p.sourceRefName),
      baseBranch: branch(p.targetRefName),
      state: state(p.status),
      updatedAt: at(p.closedDate ?? p.creationDate),
      draft: p.isDraft === true,
      review: reviewers.some((x) => Number(x.vote) < 0)
        ? "changes"
        : reviewers.some((x) => Number(x.vote) >= 10)
          ? "approved"
          : "unknown",
      labels: rows(p.labels).map((x) => str(x.name)),
    });
  }
  const base = `${repo.site.origin}/${org}`;
  return {
    base,
    cli: "az",
    headers: (secret) => ({
      Authorization: `Basic ${Buffer.from(`:${secret}`).toString("base64")}`,
    }),
    async user(c) {
      return required(
        obj(
          obj(await c("/_apis/connectionData?connectOptions=0&api-version=7.1-preview.1"))
            .authenticatedUser,
        ).id,
      );
    },
    async access(c) {
      const p = obj(await c(root + version));
      return {
        id: required(p.id),
        private: obj(p.project).visibility !== "public",
        defaultBranch: p.defaultBranch ? branch(p.defaultBranch) : undefined,
        comment: !p.isDisabled,
      };
    },
    async list(c, page) {
      const data = rows(
        obj(await c(`${list + version}&searchCriteria.status=all&$top=20&$skip=${(page - 1) * 20}`))
          .value,
      );
      return { pulls: data.map(pull), more: data.length === 20 };
    },
    async detail(c, n) {
      const url = `${list}/${n}`,
        p = obj(await c(url + version)),
        row = pull(p);
      const more = await extras(
        async () => {
          const id =
            Number(rows(obj(await c(`${url}/iterations${version}`)).value).at(-1)?.id) ||
            fail("invalid_response");
          return rows(
            obj(await c(`${url}/iterations/${id}/changes${version}&$top=100`)).changeEntries,
          ).map((f) => file(obj(f.item).path, f.originalPath));
        },
        async () =>
          rows(obj(await c(`${url}/threads${version}`)).value).flatMap((t) =>
            rows(t.comments)
              .filter((v) => !v.isDeleted && v.commentType !== "system")
              .map((v) =>
                note(`${required(t.id)}-${required(v.id)}`, v.author, v.content, v.publishedDate),
              ),
          ),
        async () =>
          rows(obj(await c(`${url}/statuses${version}`)).value).map((v, i) =>
            run(i, obj(v.context).name, v.state),
          ),
      );
      return {
        ...row,
        ...more,
        checks: overall(more.runs),
        webUrl: `${base + project}/_git/${slug}/pullrequest/${n}`,
        body: str(p.description),
        mergeable: p.mergeStatus === "conflicts" ? "conflict" : "unknown",
      };
    },
    async comment(c, n, body) {
      required(
        obj(
          await c(`${list}/${n}/threads${version}`, {
            comments: [{ parentCommentId: 0, content: body, commentType: 1 }],
            status: 1,
          }),
        ).id,
      );
    },
  };
}
