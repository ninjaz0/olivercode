import type { ToolDetails } from "@olivercode/contracts";
import type { IconName } from "../../kit/icons.ts";
import { displayPath, pathKey, relativeLabel } from "./path.ts";
import { visible } from "./schema.ts";
import { t } from "./text.ts";
import type { ResponseEntry, Tool } from "./timeline.ts";

// The task page and the board describe a step with the same icon and verb.
function toolLabel(e: Tool): [IconName, string] {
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
      return ["pen", created(e) ? t.created : t.edit];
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

function created(e: ToolDetails) {
  return e.diffs.length > 0 && e.diffs.every((d) => d.oldText == null);
}

function describe(info: ToolDetails & { title: string }, cwd: string) {
  if (info.command) return { subject: visible(info.command), path: undefined };
  const paths = new Map<string, string>();
  for (const path of [...info.paths, ...info.diffs.map((d) => d.path)])
    paths.set(pathKey(cwd, path), path);
  const path = paths.size === 1 ? paths.values().next().value : undefined;
  const subject =
    paths.size > 1
      ? t.filesCount(paths.size)
      : path
        ? displayPath(cwd, path)
        : relativeLabel(cwd, info.title);
  return { subject: visible(subject), path };
}

function caption(
  icon: IconName,
  verb: string,
  title: string,
  { subject, path }: { subject: string; path?: string },
  separator = " ",
) {
  return {
    icon,
    verb,
    title: visible(title),
    subject,
    path,
    label: subject ? verb + separator + subject : verb,
  };
}

export function stepLabel(e: Tool, cwd = "") {
  const [icon, verb] = toolLabel(e);
  const live = e.diffs.length > 0 && (e.status === "pending" || e.status === "in_progress");
  return caption(
    live ? "pen" : icon,
    live ? t.writing : verb,
    e.title,
    describe(e, cwd),
    e.toolKind === "web" ? "，" : " ",
  );
}

export function responseLabel(entry: ResponseEntry, cwd = "") {
  if (entry.kind === "question") {
    const q = entry.question;
    return caption(
      "msg",
      q.status === "cancelled" ? t.canceled : q.answer ? t.answered : t.declined,
      q.message,
      { subject: visible(q.message) },
    );
  }
  const { approval: a, tool } = entry;
  const option = a.options.find((o) => o.optionId === a.selected);
  const kind = a.toolKind || tool?.toolKind;
  const action =
    kind === "edit" && created(tool?.diffs.length ? tool : a)
      ? t.actions.create
      : kind && Object.hasOwn(t.actions, kind)
        ? t.actions[kind as keyof typeof t.actions]
        : "";
  let answer: string = a.automatic ? t.automatic : t.approved;
  if (a.status === "cancelled") answer = t.canceled;
  else if (option?.kind === "allow_once" || option?.kind === "allow_always")
    answer = a.automatic ? t.autoAllowed : t.allowed;
  else if (option?.kind === "reject_once" || option?.kind === "reject_always")
    answer = a.automatic ? t.autoDenied : t.denied;
  const requested = a.command || a.paths.length || a.diffs.length || !tool ? a : tool;
  const subject = describe(
    { ...requested, command: a.command || tool?.command, title: a.title },
    cwd,
  );
  const title = tool?.title && tool.title !== a.title ? [a.title, tool.title].join("\n") : a.title;
  return caption("shield", action ? `${answer} ${action}` : answer, title, subject);
}
