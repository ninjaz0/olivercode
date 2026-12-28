import type { IssueChange, IssuePlan, IssueResult } from "@olivercode/contracts";
import type { Accounts } from "./accounts.ts";
import { fail } from "./driver.ts";
import { checkWrite, destination, prepare, review, submit } from "./plans.ts";

export function writes(store: Accounts, trust: (dir: string) => Promise<void>) {
  const plans = new Map<string, { plan: IssuePlan; revision: string }>();
  const completed = new Map<string, IssueResult>();
  async function inspect(projectDir: string, change: IssueChange) {
    await trust(projectDir);
    const { port, capabilities } = await store.writable(destination(change), projectDir);
    const current = change.kind === "create" ? undefined : await store.read(change.ref);
    return { port, current, ...(await review(port, capabilities, change, current)) };
  }
  async function plan({ projectDir, change: raw }: { projectDir: string; change: IssueChange }) {
    const revision = store.data().revision;
    const { change, version, warnings, fields } = await inspect(projectDir, raw);
    if (revision !== store.data().revision) fail("stale_plan");
    const plan: IssuePlan = {
      projectDir,
      change,
      version,
      warnings,
      fields,
      planId: crypto.randomUUID(),
      expiresAt: Date.now() + 300000,
    };
    for (const [id, item] of plans) if (item.plan.expiresAt <= Date.now()) plans.delete(id);
    if (plans.size >= 100) fail("busy");
    plans.set(plan.planId, { plan: structuredClone(plan), revision });
    return plan;
  }
  async function finish(result: IssueResult) {
    if (result.status !== "unknown") {
      await store.update((d) => {
        d.pending = d.pending.filter((p) => p.planId !== result.planId);
      }, "remote");
      completed.set(result.planId, structuredClone(result));
      if (completed.size > 500) completed.delete(completed.keys().next().value ?? "");
    }
    return result;
  }
  async function recheck({ planId }: { planId: string }) {
    const item = store.data().pending.find((p) => p.planId === planId);
    if (!item) return structuredClone(completed.get(planId) ?? fail("stale_plan"));
    return finish(await checkWrite(item, await store.driver(item.scope), store.read));
  }
  async function execute({ planId, version }: { planId: string; version: string }) {
    const item = plans.get(planId);
    if (!item) return recheck({ planId });
    plans.delete(planId);
    const { plan, revision } = item;
    if (
      plan.version !== version ||
      plan.expiresAt <= Date.now() ||
      store.data().revision !== revision
    )
      fail("stale_plan");
    const next = await inspect(plan.projectDir, plan.change);
    if (next.version !== version) fail("stale_plan");
    const pending = await prepare(plan, next.expected, next.port, next.current);
    if (store.data().pending.some((p) => p.fingerprint === pending.fingerprint))
      fail("check_first");
    if (plan.expiresAt <= Date.now()) fail("stale_plan");
    await store.update((d) => {
      d.pending.push(pending);
    });
    const receipt = await submit(next.port, next.change);
    if (receipt.key || receipt.commentId) {
      pending.key ??= receipt.key;
      pending.commentId = receipt.commentId;
      await store.update((d) => {
        d.pending = d.pending.map((p) => (p.planId === planId ? pending : p));
      });
    }
    const result = await checkWrite(pending, next.port, store.read, receipt.rejected);
    if (receipt.lost && result.status === "partial") result.status = "unknown";
    return finish(result);
  }
  return { plan, execute, recheck };
}
