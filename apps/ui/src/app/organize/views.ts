import { type AppSettings, Organizer } from "@olivercode/contracts";
import { useSyncExternalStore } from "react";
import { clear, defaults, type Filter, type View } from "./model.ts";

let active = clear;
const listeners = new Set<() => void>();
export function setFilter(value: Filter) {
  active = { search: value.search, unread: value.unread };
  for (const listener of listeners) listener();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const currentFilter = () => active;
export const useFilter = () => useSyncExternalStore(subscribe, currentFilter);
export function snapshot(settings: AppSettings, filter: Filter, name: string, id: string): View {
  const { group, hiddenFolders } = settings.sidebar;
  const { sort, grouping } = settings.organizer ?? defaults;
  return {
    id,
    name: name.trim(),
    group,
    hiddenFolders,
    folderOrder: settings.folderOrder,
    sort,
    grouping,
    search: filter.search,
    unread: filter.unread,
  };
}
export function applyView(settings: AppSettings, view: View): Partial<AppSettings> {
  const { sort, grouping, group, hiddenFolders, folderOrder } = view;
  return {
    folderOrder,
    sidebar: { ...settings.sidebar, group, hiddenFolders },
    organizer: { ...(settings.organizer ?? defaults), sort, grouping },
  };
}
// Only a short, explicit list from the assistant message is eligible. The user
// accepts it once and any personal layout then takes precedence.
export function suggestion(message?: string) {
  const raw = message?.match(/"sidebarRow"\s*:\s*(\[[^\]]{1,100}\])/u)?.[1];
  if (!raw) return;
  try {
    const row = Organizer.shape.row.safeParse(JSON.parse(raw)).data;
    if (row?.includes("title")) return row;
  } catch {}
}
