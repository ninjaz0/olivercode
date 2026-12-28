import { connection } from "./access.ts";
import { applyBranch, branchPlan } from "./branch.ts";
import { digest, fail, same } from "./process.ts";
import { refresh, refreshPlan, type Transfer } from "./remote.ts";
import { type Host, type Repo, status } from "./repo.ts";

export async function autoKey(r: Repo, plan: Awaited<ReturnType<typeof refreshPlan>>) {
  const s = await status(r);
  const { to, ref } = plan;
  if (
    !s.branch ||
    s.branch !== to.branch ||
    s.main !== ref ||
    s.upstream !== `${to.remote}/${to.branch}` ||
    !same(r.common, r.meta)
  )
    return;
  return digest([r.key, to.url, to.source, ref]);
}

export async function update(
  host: Host,
  r: Repo,
  transfer: Transfer,
  pins: string,
  verify: () => Promise<void>,
) {
  const plan = await refreshPlan(host, r);
  const approval = await autoKey(r, plan);
  const check = async () => {
    await verify();
    if (transfer.signal.aborted) fail("cancelled");
    if (!approval || host.preferences?.(r.root).autoKey !== approval) fail("auto_changed");
    const s = await status(r);
    if (
      s.branch !== plan.to.source ||
      s.head !== plan.to.head ||
      s.main !== plan.ref ||
      s.upstream !== plan.ref.slice(13)
    )
      fail("stale_plan");
    if (s.dirty || s.conflicted) fail("dirty");
    if (s.ahead) fail("diverged");
    if (
      (await host.tasks()).some(
        (t) =>
          same(t.projectDir, r.root) &&
          (["running", "awaiting_answer", "awaiting_approval", "queued"].includes(t.state) ||
            t.recording),
      )
    )
      fail("project_busy");
  };
  await check();
  if (plan.to.protocol !== "file") {
    const offer = await connection(host, r.git, plan.to.url, transfer, pins);
    if (offer.info.helper && offer.info.approved) transfer.access = offer.grant("saved");
    else if (plan.to.protocol === "ssh") fail("login_required");
  }
  const tip = await refresh(host, r, plan.info.version, transfer, check);
  await check();
  if (tip === plan.to.head) return "up_to_date";
  const move = await branchPlan(host, r, { kind: "forward" });
  if (move.head !== plan.to.head || move.target !== tip || move.branch !== plan.to.source)
    fail("stale_plan");
  await applyBranch(host, r, move, check);
  return "updated";
}
