import type { AppSettings, Task } from "@olivercode/contracts";
import { type Batch, batches } from "./batches.ts";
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
    if (t.delegate || t.folderMissing) continue;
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
  batch?: Batch;
  fold?: "settled" | "snoozed";
  path?: string;
  groupId?: string | null;
};
export function byOrder(a: { manualOrder?: number }, b: { manualOrder?: number }) {
  return (a.manualOrder ?? Infinity) - (b.manualOrder ?? Infinity);
}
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
  const grouped = batches(lists.tasks);
  if (group === "group") {
    // Collapse a batch only if doing so respects its members' chosen positions.
    for (const [id, batch] of grouped) {
      batch.members.sort(byOrder);
      const first = batch.members[0] ?? batch.first;
      const start = first.manualOrder;
      if (
        batch.members.some(
          (t, i) =>
            t.groupId !== first.groupId || (start !== undefined && t.manualOrder !== start + i),
        )
      )
        grouped.delete(id);
      else batch.first = first;
    }
  }
  const sections = new Map<string, Task[]>();
  const rows: ListItem[] = [];
  const paths = new Map<string, string>();
  if (group === "folder")
    for (const f of folders(lists, manual)) paths.set(pathKey(f.path), f.path);
  for (const t of lists.tasks.values()) {
    if (t.delegate || t.sideOf || t.box === "archived" || hidden.has(pathKey(t.projectDir)))
      continue;
    const batch = t.box === "active" && t.batchId ? grouped.get(t.batchId) : undefined;
    if (batch && batch.first !== t) continue;
    let key: string = t.box;
    if (t.box === "active") {
      if (group === "folder") {
        key = `folder-${pathKey(t.projectDir)}`;
        if (!paths.has(pathKey(t.projectDir))) paths.set(pathKey(t.projectDir), t.projectDir);
      } else if (group === "group")
        key = t.groupId && lists.groups.has(t.groupId) ? `group-${t.groupId}` : "other";
      else if (batch)
        key = batch.waiting
          ? "waiting"
          : batch.running
            ? "doing"
            : batch.finished === batch.members.length
              ? "completed"
              : "stopped";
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
    options: Partial<Pick<Heading, "icon" | "fold" | "path" | "groupId">> = {},
  ) {
    const tasks = sections.get(key) ?? [];
    if (
      !tasks.length &&
      (options.groupId === undefined || (options.groupId === null && !lists.groups.size))
    )
      return;
    rows.push({ key, title, length: tasks.length, ...options });
    if (options.fold && !expanded.has(options.fold)) return;
    for (const task of tasks.sort(
      options.groupId !== undefined
        ? byOrder
        : (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            (b.pinnedAt ?? b.updatedAt) - (a.pinnedAt ?? a.updatedAt),
    )) {
      const batch = task.box === "active" && task.batchId ? grouped.get(task.batchId) : undefined;
      if (!batch) {
        rows.push(task);
        continue;
      }
      const key = `batch-${batch.id}`;
      rows.push({ key, title: task.title, length: batch.members.length, batch });
      if (expanded.has(key)) rows.push(...batch.members);
    }
  }
  if (group === "progress") {
    for (const key of ["pinned", "waiting", "doing", "stopped", "completed"] as const)
      add(key, text[key]);
  } else if (group === "group") {
    for (const g of [...lists.groups.values()].sort(byOrder))
      add(`group-${g.groupId}`, g.name, { icon: "list", groupId: g.groupId });
    add("other", text.noGroup, { groupId: null });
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
