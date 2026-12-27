import type { IconName } from "../../kit/icons.ts";
import { t } from "./text.ts";
import type { Tool } from "./timeline.ts";

// The task page and the board describe a step with the same icon and verb.
export function toolLabel(e: Tool): [IconName, string] {
  if (e.status === "failed") return ["info", t.failed];
  if (e.status === "cancelled") return ["stop", t.canceled];
  if (e.status === "in_progress" || e.status === "pending") return ["clock", t.running];
  switch (e.toolKind) {
    case "read":
      return ["file", t.read];
    case "image":
      return ["img", t.look];
    case "search":
      return ["search", t.searchResult];
    case "web":
      return ["web", t.web];
    case "edit":
      return ["pen", e.diffs[0]?.oldText == null ? t.created : t.edit];
    case "create":
      return ["folder", t.created];
    case "move":
      return ["folder", t.move];
    case "execute":
      return ["term", t.run];
    case "delete":
      return ["trash", t.remove];
    default:
      return ["tool", t.other];
  }
}
