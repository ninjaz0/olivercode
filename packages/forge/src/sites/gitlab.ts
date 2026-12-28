import { fail } from "../safety.ts";
import {
  actor,
  at,
  check,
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
export function gitlab({ site, owner, name }: Repo): Provider {
  const project = `/projects/${enc(`${owner}/${name}`)}`;
  const list = `${project}/merge_requests`;
  function pull(p: Row) {
    const refs = obj(p.diff_refs);
    return summary({
      number: Number(p.iid),
      id: required(p.id),
      title: str(p.title),
      author: actor(p.author),
      head: required(refs.head_sha ?? p.sha),
      base: required(refs.base_sha),
      headBranch: required(p.source_branch),
      baseBranch: required(p.target_branch),
      state: state(p.state),
      updatedAt: at(p.updated_at),
      draft: p.draft === true || p.work_in_progress === true,
      labels: Array.isArray(p.labels) ? p.labels.map(str) : [],
      checks: check(obj(p.head_pipeline).status),
    });
  }
  return {
    cli: "glab",
    base: `${site.origin}/api/v4`,
    headers: (secret) => ({ "PRIVATE-TOKEN": secret }),
    async user(c) {
      return required(obj(await c("/user")).username);
    },
    async access(c) {
      const p = obj(await c(project));
      return {
        id: required(p.id),
        private: p.visibility !== "public",
        defaultBranch: str(p.default_branch) || undefined,
        comment: p.merge_requests_enabled !== false,
      };
    },
    async list(c, page) {
      const data = rows(
        await c(`${list}?scope=all&state=all&order_by=updated_at&per_page=20&page=${page}`),
      );
      const pulls = [];
      for (const row of data) {
        const p = obj(row.diff_refs).base_sha ? row : obj(await c(`${list}/${Number(row.iid)}`));
        if (obj(p.diff_refs).base_sha) pulls.push(pull(p));
      }
      return { pulls, more: data.length === 20 };
    },
    async detail(c, n) {
      const path = `${list}/${n}`,
        p = obj(await c(path)),
        row = pull(p);
      const more = await extras(
        async () =>
          rows(await c(`${path}/diffs?per_page=100`)).map((f) =>
            file(f.new_path, f.old_path, f.diff),
          ),
        async () =>
          rows(await c(`${path}/notes?per_page=100&sort=desc`))
            .filter((v) => !v.system)
            .map((v) => note(v.id, v.author, v.body, v.created_at)),
        async () =>
          rows(await c(`${path}/pipelines?per_page=100`))
            .filter((v) => v.sha === row.head)
            .slice(0, 1)
            .map((v, i) => run(i, v.ref, v.status)),
      );
      return {
        ...row,
        ...more,
        checks: more.runs.length ? overall(more.runs) : row.checks,
        webUrl: `${site.origin}/${[...owner.split("/"), name].map(enc).join("/")}/-/merge_requests/${n}`,
        body: str(p.description),
        mergeable: p.has_conflicts
          ? "conflict"
          : p.detailed_merge_status === "mergeable"
            ? "clean"
            : "unknown",
      };
    },
    async refs(c, id, source, target) {
      const oid = async (branch: string) =>
        required(obj(obj(await c(`${project}/repository/branches/${enc(branch)}`)).commit).id);
      const head = await oid(source);
      const base = await oid(target);
      const opened = rows(
        await c(
          list +
            "?state=opened&scope=all&source_branch=" +
            enc(source) +
            "&target_branch=" +
            enc(target) +
            "&per_page=100",
        ),
      );
      const found = opened.find(
        (p) =>
          str(p.source_project_id) === id &&
          str(p.target_project_id) === id &&
          p.source_branch === source &&
          p.target_branch === target,
      );
      if (!found && opened.length === 100) fail("too_large");
      if (found && found.sha !== head) fail("stale_plan");
      return { head, base, existing: found ? Number(required(found.iid)) : undefined };
    },
    async open(c, { source, target, title, body, draft }) {
      const result = obj(
        await c(list, {
          source_branch: source,
          target_branch: target,
          description: body,
          title: draft && !/^draft:/i.test(title) ? `Draft: ${title}` : title,
        }),
      );
      if (result.source_branch !== source || result.target_branch !== target)
        fail("result_unknown");
      return Number(required(result.iid));
    },
    async comment(c, n, body) {
      required(obj(await c(`${list}/${n}/notes`, { body })).id);
    },
  };
}
