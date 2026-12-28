import type { AppSettings, ForgeLink } from "@olivercode/contracts";

type Link = Pick<ForgeLink, "taskId" | "state" | "repo" | "number">;
const key = (l: Link) =>
  JSON.stringify([l.taskId, l.repo.host, l.repo.owner, l.repo.name, l.number]);
// Read the forge's local index only. While it is loading or unavailable no
// automatic sweep may conclude that a task has no open pull requests.
export function linkPolicy(settings: () => AppSettings["organizer"]) {
  let links: Map<string, Link> | undefined;
  let blocked = true;
  let snapshot = new Map<string, Set<Link["state"]>>();
  let update: ((merged?: Set<string>) => Promise<void>) | undefined;
  let version = 0;
  function allowed(id: string, merged: boolean) {
    if (blocked) return false;
    const states = snapshot.get(id),
      prefs = settings();
    if (states && (prefs?.keepLinked || states.has("open"))) return false;
    return !merged || !!(prefs?.settleMerged && states?.has("merged"));
  }
  async function refresh(read: () => Promise<{ links: Link[] }>) {
    const token = ++version;
    blocked = true;
    const result = await read().catch(() => undefined);
    if (token !== version || !result) return;
    const initial = !links;
    const next = new Map<string, Link>(),
      merged = new Set<string>();
    snapshot = new Map();
    for (const link of result.links) {
      const k = key(link);
      const states = snapshot.get(link.taskId) ?? new Set<Link["state"]>();
      states.add(link.state);
      snapshot.set(link.taskId, states);
      next.set(k, link);
      if (link.state === "merged" && links?.get(k)?.state === "open") merged.add(link.taskId);
    }
    links = next;
    blocked = false;
    // Never sweep historical merges on restart or when the user reopens a task.
    if (initial) await update?.();
    else if (merged.size && settings()?.settleMerged) await update?.(merged);
  }
  return {
    allowed,
    refresh,
    listen(fn: typeof update) {
      update = fn;
      return () => {
        update = undefined;
      };
    },
  };
}
