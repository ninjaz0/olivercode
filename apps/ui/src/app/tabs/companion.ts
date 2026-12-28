import { currentRoute, go, type Route } from "../route.ts";
export type TaskRoute = Extract<Route, { page: "task" }>;
const recent: string[] = [];
export function remember(id: string) {
  const before = recent.indexOf(id);
  if (before >= 0) recent.splice(before, 1);
  recent.unshift(id);
  recent.length = Math.min(30, recent.length);
}
export const recentIds = () => recent;
export function splitRoute(current: TaskRoute, id: string): TaskRoute {
  if (current.taskId === id) return current;
  const peers = Array.from(new Set([...(current.peers ?? []), id]));
  return { page: "task", taskId: current.taskId, beside: id, peers };
}
export function alongside(id: string) {
  const route = currentRoute();
  if (route.page === "task") go(splitRoute(route, id));
}
export function dropPeer(route: TaskRoute, id: string) {
  const peers = route.peers?.filter((v) => v !== id);
  return { ...route, beside: route.beside === id ? peers?.at(-1) : route.beside, peers };
}
