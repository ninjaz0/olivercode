import { type AppSettings, Organizer, type Task } from "@olivercode/contracts";
import { pathKey } from "./paths.ts";

export const defaults = Organizer.parse({});
export type Badge = Organizer["badges"][string];
export type View = Organizer["views"][number];
export type Filter = Pick<View, "search" | "unread">;
export const clear: Filter = { search: "", unread: false };
export function scope(sidebar: AppSettings["sidebar"], filter: Filter) {
  const hidden = new Set(sidebar.hiddenFolders.map(pathKey));
  const term = filter.search.trim().toLowerCase();
  return (t: Task) =>
    !hidden.has(pathKey(t.projectDir)) &&
    (!filter.unread || t.unread) &&
    (!term || [t.title, t.projectDir].some((v) => v.toLowerCase().includes(term)));
}
export function nextOrder(ids: string[], source: string, target: string, after: boolean) {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return ids;
  const others = ids.filter((id) => id !== source);
  others.splice(others.indexOf(target) + Number(after), 0, source);
  return others;
}
export function latestReminder(tasks: Iterable<Task>, groupId: string | null, moving: string[]) {
  if (!groupId) return;
  const ids = new Set(moving);
  let at = 0;
  for (const t of tasks) {
    if (
      t.groupId !== groupId ||
      ids.has(t.taskId) ||
      t.sideOf ||
      t.delegate ||
      t.box === "archived"
    )
      continue;
    if (t.box !== "snoozed" || t.wakeAt === undefined) return;
    at = Math.max(at, t.wakeAt);
  }
  if (at > Date.now()) return at;
}
