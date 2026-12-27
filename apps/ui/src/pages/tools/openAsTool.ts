import type { PermissionMode } from "@olivercode/contracts";
import { go, type Route } from "../../app/route.ts";

export interface CompletedTask {
  title: string;
  text: string;
  agentId?: string;
  permission?: PermissionMode;
}

const drafts = new WeakMap<Route, CompletedTask>();
// Only the original request is prefilled. No conversation, attachments or project path.
export function openAsTool(task: CompletedTask) {
  const route = { page: "tools" } as const;
  drafts.set(route, { ...task });
  go(route);
}

export const taskForRoute = (route: Route) => drafts.get(route);
