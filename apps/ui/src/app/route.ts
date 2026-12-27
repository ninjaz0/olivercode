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

type Destination = Route | "quit";
type LeaveGuard = (next: Destination, proceed: () => void) => void;
let active: { check: LeaveGuard } | undefined;
export const hasLeaveGuard = () => active !== undefined;

// The current page owns the confirmation UI. Dropping proceed cancels the
// navigation without unmounting the editor or publishing a transient route.
export function registerLeaveGuard(check: LeaveGuard) {
  const owner = { check };
  active = owner;
  return () => {
    if (active === owner) active = undefined;
  };
}

function beforeLeave(next: Destination, action: () => void) {
  const owner = active;
  if (!owner) return action();
  const from = route;
  let used = false;
  owner.check(next, () => {
    if (used || owner !== active || from !== route) return;
    used = true;
    action();
  });
}

export function requestQuit(quit: () => void) {
  beforeLeave("quit", quit);
}

export function go(next: Route) {
  if (next === route) return;
  beforeLeave(next, () => {
    route = next;
    for (const l of listeners) l();
  });
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useRoute = () => useSyncExternalStore(subscribe, currentRoute);
