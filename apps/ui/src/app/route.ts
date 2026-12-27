// Which page is open. Kept outside React so notifications and shortcuts can change it too.
import { useSyncExternalStore } from "react";

export type Panel = "changes" | "web" | "files" | "terminal";
export type Route =
  | { page: "welcome" }
  | { page: "new"; projectDir?: string; text?: string; scratch?: boolean }
  | { page: "task"; taskId: string; panel?: Panel; path?: string; entryId?: string; find?: boolean }
  | { page: "board" }
  | { page: "tools"; toolId?: string }
  | { page: "settings"; section?: string };
let route: Route = { page: "new" };
const listeners = new Set<() => void>();
export const currentRoute = () => route;
export function go(next: Route) {
  route = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useRoute = () => useSyncExternalStore(subscribe, currentRoute);
