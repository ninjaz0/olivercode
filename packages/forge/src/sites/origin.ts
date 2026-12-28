import type { Runner } from "../cli.ts";
import { fail, json } from "../safety.ts";
import { collection, hosted, login, project, unwrap } from "./hosted.ts";
import { enc, file, note, obj, overall, type Provider, type Repo, run, str } from "./model.ts";

export async function originCommand(cli: Runner, repo: Repo, path: string, signal?: AbortSignal) {
  const target = ["-R", `${repo.owner}/${repo.name}`];
  async function call(args: string[]) {
    const result = await cli(args, { signal });
    if (result.code) fail(result.error);
    return json(result.out);
  }
  if (path === "/account") return call(["auth", "status", "--json"]);
  if (path === "/repository")
    return call(["repo", "view", ...target, "--json", "org,name,defaultBranch,mirrorStatus"]);
  const match = /^\/(list|view)\/(\d+)$/.exec(path) ?? fail();
  const list = match[1] === "list",
    n = Number(match[2]);
  const args = list
    ? ["pr", "list", ...target, "--limit", String(Math.min(1000, 20 * n))]
    : ["pr", "view", String(n), ...target];
  const fields = [
    "number",
    "title",
    "state",
    "status",
    "author",
    "body",
    "headRefName",
    "baseRefName",
    "headRefOid",
    "baseRefOid",
    "headBranch",
    "baseBranch",
    "headSha",
    "baseSha",
    "isDraft",
    "updatedAt",
    "comments",
    "files",
    "checks",
    "url",
  ];
  const help = await cli([...args, "--json", "help"], { signal });
  const selected = fields.filter((x) => new RegExp(`\\b${x}\\b`).test(help.out));
  const fallback = list
    ? "number,title,status"
    : "number,title,body,status,headSha,baseSha,headBranch,baseBranch,author,updatedAt";
  return call([...args, "--json", selected.includes("number") ? selected.join(",") : fallback]);
}
export function origin({ site, owner, name }: Repo): Provider {
  if (owner.includes("/") || site.origin !== "https://cursor.com") fail("invalid_url");
  return {
    base: site.origin,
    cli: "origin",
    headers: () => fail("cli_missing"),
    async user(c) {
      return login(await c("/account"));
    },
    async access(c) {
      const p = obj(await c("/repository"));
      if (p.mirrorStatus && !["no-mirror", "outbound"].includes(str(p.mirrorStatus)))
        fail("github_mirror");
      return project(p);
    },
    async list(c, page) {
      const list = collection(await c(`/list/${page}`), "pullRequests", "pulls").slice(
        (page - 1) * 20,
        page * 20,
      );
      const pulls = [];
      for (const item of list) {
        const p =
          item.headSha || item.headRefOid
            ? item
            : unwrap(await c(`/view/${Number(item.number)}`), "pull", "pullRequest");
        pulls.push(hosted(p));
      }
      return { pulls, more: list.length === 20 && page < 50 };
    },
    async detail(c, n) {
      const p = unwrap(await c(`/view/${n}`), "pull", "pullRequest"),
        row = hosted(p);
      const runs = collection(p.checks).map((x, i) => run(i, x.name, x.state ?? x.status));
      const webUrl = `${site.origin}/codebase/${enc(owner)}/${enc(name)}/pull/${n}`;
      return {
        ...row,
        checks: p.checks ? overall(runs) : "unknown",
        webUrl: str(p.url).startsWith(`${site.origin}/`) ? str(p.url) : webUrl,
        body: str(p.body),
        mergeable: "unknown",
        runs,
        timeline: collection(p.comments).map((v) => note(v.id, v.author, v.body, v.createdAt)),
        files: collection(p.files).map((f) =>
          file(f.path ?? f.filename, f.oldPath, f.patch, f.additions, f.deletions),
        ),
        incomplete: [
          ...(!p.files ? ["files" as const] : []),
          ...(!p.comments ? ["timeline" as const] : []),
          ...(!p.checks ? ["runs" as const] : []),
        ],
      };
    },
  };
}
