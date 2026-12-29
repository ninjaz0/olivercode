import type { AppClient } from "@olivercode/contracts";
import { useSyncExternalStore } from "react";
import type { Target, TaskWindows } from "../../../desktop/src/windows/protocol.ts";
import { forgetDraft } from "../composer/draft.ts";
import { flushDrafts } from "../composer/save.ts";
import { forgetQuestions } from "../pages/task/questionDrafts.ts";
import { o } from "./organize/text.ts";
import { currentRoute, go, hasLeaveGuard, type Route, redirect } from "./route.ts";

declare global {
  interface Window {
    taskWindows?: TaskWindows;
  }
}
export let owner: string | undefined;
let ids = new Set<string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
const released = new Set<(client: AppClient, id: string) => void>();
export function onReleased(fn: (client: AppClient, id: string) => void) {
  released.add(fn);
}
let away = new Set<string>();
function publish() {
  away = new Set([...ids, ...pending]);
  for (const listener of listeners) listener();
}
export function isAway(id?: string) {
  return id !== undefined && away.has(id);
}
export function subscribeOwners(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useOwners = () => useSyncExternalStore(subscribeOwners, () => away);
export const useAway = (id?: string) => useSyncExternalStore(subscribeOwners, () => isAway(id));
export function returnHere(taskId: string, route?: Target) {
  return window.taskWindows?.request({ type: "return", taskId, route }).catch(() => undefined);
}
export async function detach(client: AppClient, taskId: string) {
  const api = window.taskWindows;
  if (!api || owner || pending.has(taskId)) return;
  const route = currentRoute();
  if (ids.has(taskId)) {
    go({ page: "task", taskId });
    return;
  }
  if (hasLeaveGuard()) return o.draftError;
  pending.add(taskId);
  publish();
  try {
    if (!(await flushDrafts(client.engine))) return o.draftError;
    const result = await api.request({
      type: "detach",
      taskId,
      route: route.page === "task" && route.taskId === taskId ? route : undefined,
    });
    if (result.status === "limit") return o.limit;
    if (result.status === "failed") return o.openError;
  } catch {
    return o.openError;
  } finally {
    pending.delete(taskId);
    publish();
  }
}
export async function initWindows(client: AppClient) {
  const api = window.taskWindows;
  if (!api) return;
  function sync(next: string[]) {
    const prev = ids;
    ids = new Set(next);
    for (const id of prev)
      if (!ids.has(id)) {
        forgetDraft(client, id);
        forgetQuestions(client, id);
        for (const fn of released) fn(client, id);
      }
    publish();
  }
  const state = await api.request({ type: "state" });
  owner = state.owner;
  sync(state.ids);
  if (state.route) go(state.route);
  redirect((next: Route) => {
    if (
      next.page === "task" &&
      (next.panel === "web" || next.panel === "devices") &&
      (next.taskId === owner || ids.has(next.taskId))
    ) {
      void returnHere(next.taskId, next);
      return true;
    }
    if (
      owner
        ? next.page !== "task" || next.taskId !== owner
        : next.page === "task" && ids.has(next.taskId)
    ) {
      const route: Target =
        next.page === "welcome" || next.page === "batch" ? { page: "new" } : next;
      void api.request({ type: "focus", route }).catch(() => {});
      return true;
    }
    return false;
  });
  api.subscribe((e) => {
    if (e.type === "owners") sync(e.ids);
    if (e.type === "go") go(e.route);
    if (e.type === "save" && owner) {
      const root = document.getElementById("root");
      if (root) root.inert = true;
      void (async () => {
        const ok = !hasLeaveGuard() && (await flushDrafts(client.engine).catch(() => false));
        await api.request({ type: "saved", token: e.token, ok }).catch(() => {});
        if (root) root.inert = false;
        if (!ok) window.dispatchEvent(new Event("oc-save-failed"));
      })();
    }
  });
}
