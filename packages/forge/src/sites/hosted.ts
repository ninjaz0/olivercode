import { actor, at, obj, type Row, required, rows, state, str, summary } from "./model.ts";
export function unwrap(value: unknown, ...names: string[]) {
  const data = obj(value);
  for (const key of names) if (data[key] && typeof data[key] === "object") return obj(data[key]);
  return data;
}
export function collection(value: unknown, ...names: string[]) {
  if (Array.isArray(value)) return rows(value);
  for (const key of [...names, "items", "data"]) {
    const data = obj(value)[key];
    if (Array.isArray(data)) return rows(data);
  }
  return [];
}
export function login(value: unknown) {
  const user = unwrap(value, "user", "account", "principal", "viewer");
  const p = obj(user.user);
  return required(
    user.login ??
      user.username ??
      p.login ??
      p.username ??
      user.handle ??
      user.userId ??
      user.id ??
      user.email,
  );
}
export function project(value: unknown, comment = false) {
  const repo = unwrap(value, "repo", "repository");
  return {
    id: required(repo.id ?? repo.fullName ?? repo.name),
    private: repo.private !== false && repo.visibility !== "public",
    defaultBranch: str(repo.defaultBranch ?? repo.default_branch) || undefined,
    comment,
  };
}
export function hosted(p: Row) {
  const n = Number(p.number ?? p.pullNumber ?? p.index);
  const src = obj(p.head),
    dst = obj(p.base);
  const headBranch = required(
    p.headRefName ?? p.headBranch ?? p.head_branch ?? src.ref ?? src.branch ?? p.headRef ?? p.head,
  );
  return summary({
    id: required(p.id ?? n),
    number: n,
    title: str(p.title),
    author: actor(p.author ?? p.createdBy ?? p.user ?? p.authorLogin),
    state: p.mergedAt ? "merged" : state(p.state ?? p.status),
    draft: !!(p.draft ?? p.isDraft),
    head: required(
      p.headRefOid ?? p.headSha ?? p.headOid ?? p.head_sha ?? p.headCommitOid ?? src.sha ?? src.oid,
    ),
    base: required(
      p.baseRefOid ?? p.baseSha ?? p.baseOid ?? p.base_sha ?? p.baseCommitOid ?? dst.sha ?? dst.oid,
    ),
    headBranch: headBranch.replace(/^[^:]+:/, "").replace(/^refs\/heads\//, ""),
    baseBranch: required(
      p.baseRefName ??
        p.baseBranch ??
        p.base_branch ??
        dst.ref ??
        dst.branch ??
        p.baseRef ??
        p.base,
    ).replace(/^refs\/heads\//, ""),
    updatedAt: at(p.updatedAt ?? p.updated_at ?? p.createdAt),
    labels: rows(p.labels).map((x) => str(x.name)),
  });
}
