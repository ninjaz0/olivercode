import type { AgentStatus } from "@olivercode/contracts";
import type { IconName } from "../kit/icons.ts";
import { text } from "./text.ts";

// Names of AIs the user added, kept by the store as it reads the agent list.
const added = new Map<string, string>();
export function rememberAgent({ agentId, name }: AgentStatus) {
  if (name) added.set(agentId, name);
}
export function agentName(id: string) {
  const key = id.toLowerCase();
  if (Object.hasOwn(text.agentNames, key))
    return text.agentNames[key as keyof typeof text.agentNames];
  return added.get(id) ?? (/^(custom|instance)-/.test(key) ? text.addedAgent : id);
}
export function agentIcon(id: string): IconName {
  switch (id.toLowerCase()) {
    case "claude":
    case "claude-code":
      return "claude";
    case "codex":
      return "codex";
    case "anti":
    case "antigravity":
      return "anti";
    case "buddy":
    case "workbuddy":
      return "buddy";
    case "trae":
      return "trae";
    default:
      return "cube";
  }
}
