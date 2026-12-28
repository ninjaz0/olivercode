import type { AppSettings, Organizer, Task } from "@olivercode/contracts";
import { type Batch, batches } from "./batches.ts";
import { clear, defaults, type Filter, scope } from "./organize/model.ts";
import { pathKey } from "./organize/paths.ts";
import { isWaiting } from "./status.ts";
import type { AppState } from "./store.ts";
import { text } from "./text.ts";

export { pathKey };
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
export type Heading = {
  members?: Task[];
  urgent?: number;
  collapsed?: boolean;
  load?: "settled" | "archived";
  paths?: string[];
  section?: "settled" | "archived" | "snoozed";
  key: string;
  title: string;
  length: number;
  icon?: "folder" | "list";
  batch?: Batch;
  fold?: "settled" | "snoozed" | "archived";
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
  options: {
    prefs?: Organizer;
    current?: string;
    filter?: Filter;
    limit?: number;
    roots?: ReadonlyMap<string, string>;
  } = {},
) {
  const { group } = sidebar;
  const { prefs = defaults, current, filter = clear, limit = 40, roots } = options;
  const visible = scope(sidebar, filter);
  const filtered = new Map([...lists.tasks].filter(([, t]) => visible(t)));
  const grouped = batches(filtered);
  const outside = new Set(prefs.outside);
  const collapsed = new Set(prefs.collapsed);
  const waitingParents = new Set(
    [...lists.tasks.values()].flatMap((t) =>
      t.delegate && isWaiting(t) ? [t.delegate.rootTaskId] : [],
    ),
  );

  const otherGroups = new Set<string>();
  const projectKey = (path: string) => {
    const key = pathKey(path);
    return (prefs.badges[`folder-${key}`]?.grouping ?? prefs.grouping) === "repository"
      ? (roots?.get(key) ?? path)
      : path;
  };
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
  const label = (path: string) => lists.projects.get(path)?.displayName ?? folderName(path);
  const members = new Map<string, Set<string>>();
  function project(path: string) {
    const root = projectKey(path),
      id = pathKey(root);
    if (!paths.has(id)) paths.set(id, root);
    const set = members.get(id) ?? new Set<string>();
    set.add(path);
    members.set(id, set);
    return id;
  }
  if (group === "folder") {
    const hidden = new Set(sidebar.hiddenFolders.map(pathKey));
    for (const f of folders(lists, manual)) if (!hidden.has(pathKey(f.path))) project(f.path);
  }
  for (const t of filtered.values()) {
    if (t.delegate || t.sideOf) continue;
    if (t.groupId && t.box !== "active") otherGroups.add(t.groupId);
    if (t.box === "archived" && group !== "folder") continue;
    const batch = t.box === "active" && t.batchId ? grouped.get(t.batchId) : undefined;
    if (batch && batch.first !== t) continue;
    let key: string = t.box;
    if (t.box === "active") {
      if (group === "folder") {
        key = `folder-${project(t.projectDir)}`;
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
                ? outside.has(t.taskId)
                  ? "other"
                  : "doing"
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
    options: Partial<
      Pick<Heading, "icon" | "fold" | "path" | "groupId" | "paths" | "section">
    > = {},
  ) {
    const tasks = sections.get(key) ?? [];
    if (
      !tasks.length &&
      (options.groupId === undefined ||
        (options.groupId === null &&
          (!lists.groups.size || filter.search || filter.unread || sidebar.hiddenFolders.length)) ||
        (options.groupId &&
          (otherGroups.has(options.groupId) ||
            filter.search ||
            filter.unread ||
            sidebar.hiddenFolders.length)))
    )
      return;
    const children = tasks.flatMap(
      (t) => (t.box === "active" && t.batchId && grouped.get(t.batchId)?.members) || [t],
    );
    const canFold = options.groupId !== undefined || !!options.path;
    const folded = canFold && collapsed.has(key);
    rows.push({
      key,
      title,
      length: children.length,
      ...options,
      members: children,
      collapsed: canFold ? folded : undefined,
      urgent: children.filter(
        (t) => isWaiting(t) || waitingParents.has(t.taskId) || t.state === "failed",
      ).length,
    });
    if (options.fold && !expanded.has(options.fold)) return;
    if (folded) {
      const here = children.find((t) => t.taskId === current);
      if (here) rows.push(here);
      return;
    }
    if (options.fold && (group === "group" || options.fold === "archived")) {
      const groups = new Map<string, Task[]>();
      for (const task of tasks) {
        const name = group === "group" ? (task.groupId ?? "") : project(task.projectDir);
        const list = groups.get(name) ?? [];
        list.push(task);
        groups.set(name, list);
      }
      let shown = 0;
      for (const [id, bucket] of groups) {
        const sub = `${options.fold}-${group === "group" ? "group-" : "folder-"}${id}`;
        sections.set(sub, bucket);
        if (group === "group")
          add(sub, lists.groups.get(id)?.name ?? text.noGroup, {
            icon: "list",
            groupId: id || null,
            section: options.fold,
          });
        else
          add(sub, label(paths.get(id) ?? id), {
            icon: "folder",
            path: paths.get(id),
            paths: [...(members.get(id) ?? [])],
            section: options.fold,
          });
        shown += bucket.length;
        if (shown >= limit && shown < tasks.length && options.fold !== "snoozed") {
          rows.push({
            key: `more-${key}`,
            length: tasks.length - shown,
            title: "",
            load: options.fold,
          });
          break;
        }
      }
      return;
    }
    const sorted = tasks.sort(
      options.groupId !== undefined && prefs.sort === "default"
        ? byOrder
        : (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            (prefs.sort === "created"
              ? b.createdAt - a.createdAt
              : prefs.sort === "recent"
                ? b.updatedAt - a.updatedAt
                : (b.pinnedAt ?? b.updatedAt) - (a.pinnedAt ?? a.updatedAt)),
    );
    for (const task of sorted) {
      if (options.fold === "settled" && task === sorted[limit]) {
        rows.push({ key: `more-${key}`, length: tasks.length - limit, title: "", load: "settled" });
        break;
      }
      const batch = task.box === "active" && task.batchId ? grouped.get(task.batchId) : undefined;
      if (!batch) {
        rows.push(task);
        continue;
      }
      const batchKey = `batch-${batch.id}`;
      rows.push({ key: batchKey, title: task.title, length: batch.members.length, batch });
      if (expanded.has(batchKey)) rows.push(...batch.members);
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
    const rank = new Map(prefs.order.map((key, i) => [key, i]));
    const dirs = [...paths];
    if (manual) dirs.sort(([a], [b]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
    for (const [key, path] of dirs)
      add(`folder-${key}`, label(path), {
        icon: "folder",
        path,
        paths: [...(members.get(key) ?? [])],
      });
  }
  if (group === "progress") add("other", text.otherTasks);
  add("snoozed", text.snoozed, { fold: "snoozed" });
  add("settled", text.settled, { fold: "settled" });
  if (group === "folder" && expanded.has("archived"))
    add("archived", text.archivedProjects, { fold: "archived" });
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
