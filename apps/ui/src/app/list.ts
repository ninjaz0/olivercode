import type { AppSettings, Task } from "@olivercode/contracts";
import { isWaiting } from "./status.ts";
import type { AppState } from "./store.ts";
import { text } from "./text.ts";

// A drive root or a UNC path identifies Windows even in a browser on another OS.
export function pathKey(path: string) {
  return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)
    ? path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase()
    : path.replace(/\/+$/, "") || "/";
}
export function folderName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ||
    path ||
    text.noFolder
  );
}
type Lists = Pick<AppState, "projects" | "tasks" | "groups">;
export function folders({ tasks, projects }: Pick<Lists, "projects" | "tasks">, manual = false) {
  const dirs = new Map<string, { path: string; pinned: boolean; at: number; trusted: boolean }>();
  for (const p of projects.values()) {
    if (p.missing) continue;
    dirs.set(pathKey(p.projectDir), {
      path: p.projectDir,
      pinned: p.pinned,
      at: p.lastUsedAt ?? 0,
      trusted: p.trusted,
    });
  }
  for (const t of tasks.values()) {
    if (t.folderMissing) continue;
    const key = pathKey(t.projectDir);
    const item = dirs.get(key);
    if (item) item.at = Math.max(t.updatedAt, item.at);
    else dirs.set(key, { path: t.projectDir, pinned: false, at: t.updatedAt, trusted: false });
  }
  return [...dirs.values()].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || (manual ? 0 : b.at - a.at),
  );
}
type Heading = {
  key: string;
  title: string;
  length: number;
  icon?: "folder" | "list";
  fold?: "settled" | "snoozed";
  path?: string;
};
export type ListItem = Heading | Task;
export const itemKey = (item: ListItem) => ("taskId" in item ? `task-${item.taskId}` : item.key);
export function taskList(
  lists: Lists,
  sidebar: AppSettings["sidebar"],
  manual: boolean,
  expanded: ReadonlySet<string>,
) {
  const { group, hiddenFolders } = sidebar;
  const hidden = new Set(hiddenFolders.map(pathKey));
  const sections = new Map<string, Task[]>();
  const rows: ListItem[] = [];
  const paths = new Map<string, string>();
  if (group === "folder")
    for (const f of folders(lists, manual)) paths.set(pathKey(f.path), f.path);
  for (const t of lists.tasks.values()) {
    if (t.box === "archived" || hidden.has(pathKey(t.projectDir))) continue;
    let key: string = t.box;
    if (t.box === "active") {
      if (group === "folder") {
        key = `folder-${pathKey(t.projectDir)}`;
        if (!paths.has(pathKey(t.projectDir))) paths.set(pathKey(t.projectDir), t.projectDir);
      } else if (group === "group")
        key = t.groupId && lists.groups.has(t.groupId) ? `group-${t.groupId}` : "other";
      else
        key = t.pinned
          ? "pinned"
          : t.folderMissing
            ? "stopped"
            : isWaiting(t)
              ? "waiting"
              : t.state === "running" || t.state === "queued"
                ? "doing"
                : t.state === "completed"
                  ? "completed"
                  : "stopped";
    }
    const bucket = sections.get(key);
    if (bucket) bucket.push(t);
    else sections.set(key, [t]);
  }
  function add(
    key: string,
    title: string,
    options: Partial<Pick<Heading, "icon" | "fold" | "path">> = {},
  ) {
    const tasks = sections.get(key);
    if (!tasks) return;
    rows.push({ key, title, length: tasks.length, ...options });
    if (options.fold && !expanded.has(options.fold)) return;
    rows.push(
      ...tasks.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt),
    );
  }
  if (group === "progress") {
    for (const key of ["pinned", "waiting", "doing", "stopped", "completed"] as const)
      add(key, text[key]);
  } else if (group === "group") {
    for (const g of lists.groups.values()) add(`group-${g.groupId}`, g.name, { icon: "list" });
    add("other", text.noGroup);
  } else {
    for (const [key, path] of paths)
      add(`folder-${key}`, folderName(path), { icon: "folder", path });
  }
  add("snoozed", text.snoozed, { fold: "snoozed" });
  add("settled", text.settled, { fold: "settled" });
  return rows;
}
export function selectRange(ids: string[], anchor: string | undefined, id: string) {
  const start = anchor ? ids.indexOf(anchor) : -1;
  const end = ids.indexOf(id);
  if (start < 0 || end < 0) return [id];
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}
export function toggle<T>(ids: ReadonlySet<T>, id: T) {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}
