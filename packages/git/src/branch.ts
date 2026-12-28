import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, sep } from "node:path";
import type { GitBranchPlan, GitMove } from "@olivercode/contracts";
import { branchName, digest, fail, fingerprint, same, stat } from "./process.ts";
import { checkRef, type Host, type Repo, refs, status, writable } from "./repo.ts";

function within(parent: string, path: string) {
  const diff = relative(parent, path);
  return !isAbsolute(diff) && diff !== ".." && !diff.startsWith(`..${sep}`);
}
export function moving(move: GitMove) {
  return move.kind !== "delete" && (move.kind !== "create" || move.switchTo);
}
export async function branchPlan(host: Host, r: Repo, move: GitMove): Promise<GitBranchPlan> {
  await writable(r, "refs");
  const [now, list, tasks] = await Promise.all([status(r), refs(r), host.tasks()]);
  const { head, branch, dirty } = now;
  if (!head) fail("no_commits");
  if (branch) await checkRef(r, `refs/heads/${branch}`);
  if (move.kind !== "forward") await checkRef(r, `refs/heads/${branchName(move.name)}`);
  let target = head,
    unmerged: number | undefined;
  if (move.kind === "create") {
    const name = branchName(move.name);
    if (
      list.branches.some(
        (b) =>
          !b.remote &&
          b.name.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase(),
      )
    )
      fail("branch_exists");
    if (move.from)
      target = list.branches.find((b) => b.ref === move.from)?.oid ?? fail("invalid_branch");
  } else if (move.kind === "switch" || move.kind === "delete") {
    const name = branchName(move.name);
    const next = list.branches.find((b) => !b.remote && b.name === name);
    if (!next || next.current) fail("invalid_branch");
    if (next.occupied) fail("branch_occupied");
    target = next.oid;
    if (move.kind === "delete") {
      unmerged = Number(await r.git.text(r.root, ["rev-list", "--count", `${head}..${target}`]));
      if (!Number.isSafeInteger(unmerged) || unmerged < 0) fail("missing_history");
    }
  } else {
    if (!branch || !now.upstream) fail("no_upstream");
    const upstream = list.branches.find((b) => b.remote && b.name === now.upstream);
    if (!upstream) fail("no_upstream");
    target = upstream.oid;
    if (target === head) fail("up_to_date");
    if (
      (await r.git.run(r.root, ["merge-base", "--is-ancestor", head, target], { accept: [1] }))
        .code !== 0
    )
      fail("diverged");
  }
  const affected = moving(move)
    ? tasks
        .filter((t) => within(r.root, t.workDir) || within(t.workDir, r.root))
        .map((t) => ({
          taskId: t.taskId,
          title: t.title,
          busy: ["running", "awaiting_answer", "awaiting_approval", "queued"].includes(t.state),
        }))
        .sort((a, b) => a.taskId.localeCompare(b.taskId))
    : [];
  const index = fingerprint(await stat(join(r.meta, "index")));
  const version = digest([r.stamp, move, branch, head, target, dirty, affected, index, unmerged]);
  return {
    planId: randomUUID(),
    version,
    root: r.root,
    move,
    head,
    branch,
    target,
    dirty,
    affected,
    unmerged,
  };
}
export async function applyBranch(
  host: Host,
  r: Repo,
  plan: GitBranchPlan,
  verify: () => Promise<void>,
  confirmUnmerged = false,
) {
  const { move, target } = plan;
  if (move.kind === "delete" && plan.unmerged && !confirmUnmerged) fail("unmerged");
  if (moving(move)) {
    if (plan.dirty) fail("dirty");
    if (plan.affected.some((t) => t.busy)) fail("project_busy");
    const files = await r.git.text(r.root, ["ls-files", "-v", "--stage", "-z"]);
    if (
      files
        .split("\0")
        .some((line) => line && (!line.startsWith("H ") || line.startsWith("H 160000 ")))
    )
      fail("unsupported_checkout");
    await host.backup(r.root);
  }
  await verify();
  const check = await branchPlan(host, r, move);
  if (check.version !== plan.version || !same(check.root, plan.root)) fail("stale_plan");
  try {
    if (move.kind === "delete") {
      await r.git.run(r.root, [
        "update-ref",
        "--no-deref",
        "-d",
        `refs/heads/${move.name}`,
        target,
      ]);
    } else if (move.kind === "forward") {
      await r.git.run(r.root, [
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        "--no-edit",
        "--no-stat",
        "--no-autostash",
        target,
      ]);
    } else if (move.kind === "create" && !move.switchTo) {
      await r.git.run(r.root, ["branch", "--no-track", "--", move.name, target]);
    } else {
      await r.git.run(r.root, [
        "switch",
        "--no-guess",
        "--no-overwrite-ignore",
        "--no-recurse-submodules",
        ...(move.kind === "create" ? ["--no-track", "-c", move.name, target] : ["--", move.name]),
      ]);
    }
  } catch {
    fail("check_branch");
  }
  const result = await status(r);
  if (
    moving(move) &&
    (result.head !== target ||
      result.branch !== (move.kind === "forward" ? plan.branch : move.name))
  )
    fail("check_branch");
  return result;
}
