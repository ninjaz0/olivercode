import type { Task } from "@olivercode/contracts";
import type { FilePosition, Route } from "../route.ts";

export interface Tab {
  id: number;
  taskId: string;
  projectDir: string;
  workDir: string;
  path?: string;
  position?: FilePosition;
  name?: string;
  temporary: boolean;
  beside?: string;
  peers?: string[];
}

export interface Tabs {
  items: Tab[];
  active?: number;
  selected: number[];
  anchor?: number;
  serial: number;
  closed?: Tab[];
}
export type Close = "one" | "selected" | "others" | "right" | "all";
export const initial: Tabs = { items: [], selected: [], serial: 0 };

export function destination(tab?: Tab): Route {
  if (!tab) return { page: "new" };
  return tab.path
    ? {
        page: "task",
        taskId: tab.taskId,
        panel: "files",
        path: tab.path,
        filePosition: tab.position,
      }
    : {
        page: "task",
        taskId: tab.taskId,
        ...(tab.beside && { beside: tab.beside, peers: tab.peers }),
      };
}

export function fullPath({ workDir, path }: Tab) {
  if (!path) return workDir;
  const sep = /^(?:[a-z]:[\\/]|\\\\)/i.test(workDir) ? "\\" : "/";
  return workDir.replace(/[\\/]+$/, "") + sep + path.replaceAll("/", sep);
}
export function activate(state: Tabs, id?: number): Tabs {
  return { ...state, active: id, anchor: id, selected: id === undefined ? [] : [id] };
}

type Target = Pick<Task, "taskId" | "projectDir" | "workDir">;
// Reconcile only a committed route. A file preview cannot follow a task into
// a replacement folder. A duplicate is another view, never another engine task.
export function follow(state: Tabs, route: Route, tasks: ReadonlyMap<string, Target>): Tabs {
  const live = state.items.filter((tab) => {
    const task = tasks.get(tab.taskId);
    return task?.projectDir === tab.projectDir && task.workDir === tab.workDir;
  });
  if (live.length !== state.items.length) {
    const ids = new Set(live.map((t) => t.id));
    state = { ...state, items: live, selected: state.selected.filter((id) => ids.has(id)) };
  }
  const task = route.page === "task" ? tasks.get(route.taskId) : undefined;
  if (route.page !== "task" || !task) return state.active === undefined ? state : activate(state);
  const path = route.panel === "files" ? route.path || undefined : undefined;
  const matches = (t: Tab) => t.taskId === task.taskId && t.path === path;
  const seen = live.find((t) => t.id === state.active && matches(t)) ?? live.find(matches);
  if (seen) {
    if (!path && (seen.beside !== route.beside || seen.peers !== route.peers))
      state = {
        ...state,
        items: live.map((t) =>
          t === seen ? { ...t, beside: route.beside, peers: route.peers } : t,
        ),
      };
    if (path && route.filePosition && seen.position !== route.filePosition)
      state = {
        ...state,
        items: live.map((t) => (t === seen ? { ...t, position: route.filePosition } : t)),
      };
    return seen.id === state.active ? state : activate(state, seen.id);
  }
  const id = state.serial + 1;
  const tab: Tab = {
    id,
    taskId: task.taskId,
    projectDir: task.projectDir,
    workDir: task.workDir,
    path,
    position: path ? route.filePosition : undefined,
    temporary: !!path,
    beside: route.beside,
    peers: route.peers,
  };
  const preview = path && live.find((t) => t.temporary);
  const items = preview ? live.map((t) => (t === preview ? tab : t)) : [...live, tab];
  return activate({ ...state, serial: id, items }, id);
}
export function keep(state: Tabs, tab: Tab, name = tab.name): Tabs {
  return {
    ...state,
    items: state.items.map((t) =>
      t.id === tab.id ? { ...t, name: name?.trim() || undefined, temporary: false } : t,
    ),
  };
}
export function duplicate(state: Tabs, tab: Tab): Tabs {
  const id = state.serial + 1;
  const items = state.items.flatMap((t) =>
    t.id === tab.id ? [t, { ...t, id, temporary: false }] : [t],
  );
  return activate({ ...state, serial: id, items }, id);
}
export function select(state: Tabs, id: number, range: boolean): Tabs {
  const { selected, items, anchor } = state;
  const start = items.findIndex((t) => t.id === anchor);
  const end = items.findIndex((t) => t.id === id);
  if (range && start >= 0 && end >= 0) {
    return {
      ...state,
      selected: items.slice(Math.min(start, end), Math.max(start, end) + 1).map((t) => t.id),
    };
  }
  return {
    ...state,
    anchor: id,
    selected: selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id],
  };
}
export function close(state: Tabs, id: number, what: Close): Tabs {
  const index = state.items.findIndex((t) => t.id === id);
  if (index < 0) return state;
  const selected = new Set(state.selected.includes(id) ? state.selected : [id]);
  const items = state.items.filter((tab, i) => {
    switch (what) {
      case "one":
        return i !== index;
      case "others":
        return i === index;
      case "right":
        return i <= index;
      case "selected":
        return !selected.has(tab.id);
      default:
        return false;
    }
  });
  const old = state.items.findIndex((t) => t.id === state.active);
  const kept = new Set(items.map((t) => t.id));
  const next =
    old < 0 ? undefined : (state.items.slice(old).find((t) => kept.has(t.id)) ?? items.at(-1));
  const closed = [...(state.closed ?? []), ...state.items.filter((t) => !kept.has(t.id))].slice(
    -20,
  );
  return activate({ ...state, items, closed }, next?.id);
}
export function step(state: Tabs, reverse: boolean) {
  const i = state.items.findIndex((t) => t.id === state.active);
  const n = state.items.length;
  return state.items[reverse ? (i <= 0 ? n - 1 : i - 1) : (i + 1) % n];
}

export function reopen(state: Tabs, tasks: ReadonlyMap<string, Target>) {
  const closed = [...(state.closed ?? [])];
  for (let next = closed.pop(); next; next = closed.pop()) {
    const task = tasks.get(next.taskId);
    if (!task || task.projectDir !== next.projectDir || task.workDir !== next.workDir) continue;
    const tab = { ...next, temporary: false };
    return activate({ ...state, closed, items: [...state.items, tab] }, tab.id);
  }
}
