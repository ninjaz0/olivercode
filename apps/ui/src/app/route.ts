// Which page is open. Kept outside React so notifications and shortcuts can change it too.
import type { ForgeRepo, IssueRef } from "@olivercode/contracts";
import { useSyncExternalStore } from "react";

export type Panel =
  "changes" | "web" | "files" | "terminal" | "side" | "helpers" | "pr" | "issues" | "devices";
export type FilePosition = { line: number; column: number };
export type Route =
  | {
      page: "pr";
      repo?: ForgeRepo;
      number?: number;
      taskId?: string;
      tab?: "summary" | "files" | "checks" | "commits" | "timeline" | "guide";
      merge?: boolean;
    }
  | { page: "welcome" }
  | { page: "new"; groupId?: string; projectDir?: string; text?: string; scratch?: boolean }
  | {
      page: "task";
      taskId: string;
      panel?: Panel;
      beside?: string;
      peers?: string[];
      path?: string;
      filePosition?: FilePosition;
      entryId?: string;
      citation?: import("@olivercode/contracts").Citation;
      find?: boolean;
      search?: string;
      open?: "context" | "swap" | "rewind" | "undo" | "putBack" | "taskTools";
    }
  | { page: "batch"; batchId: string; view?: "web" | "diff" | "say" }
  | { page: "board"; notice?: string }
  | { page: "tools"; toolId?: string }
  // `editId` opens the editor of one schedule. `toolId` starts a new one from a tool.
  | {
      page: "auto";
      editId?: string;
      toolId?: string;
      flows?: boolean;
      runId?: string;
      stepId?: string;
      hook?: boolean;
    }
  | { page: "issues"; ref?: IssueRef; focus?: "state" | "comment" }
  | { page: "usage"; review?: boolean; tab?: "cost" | "tokens" | "quota" }
  | { page: "settings"; section?: string };
let settingsTask: string | undefined;
export const taskBeforeSettings = () => settingsTask;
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

let intercept: ((route: Route) => boolean) | undefined;
export function redirect(fn: (route: Route) => boolean) {
  intercept = fn;
}
export function go(next: Route) {
  if (next === route) return;
  beforeLeave(next, () => {
    if (intercept?.(next)) return;
    if (next.page === "settings" && route.page !== "settings")
      settingsTask = route.page === "task" ? route.taskId : undefined;
    route = next;
    for (const l of listeners) l();
  });
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useRoute = () => useSyncExternalStore(subscribe, currentRoute);
