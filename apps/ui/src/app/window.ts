import type { AppClient } from "@olivercode/contracts";

type Info = Awaited<ReturnType<AppClient["shell"]["info"]>>;
export function titleInsets(info?: Pick<Info, "platform" | "titleBar">) {
  const bar = info?.titleBar;
  return {
    left: Math.max(info?.platform === "darwin" ? 80 : 0, bar?.left ?? 0),
    right: Math.max(!info || info.platform === "win32" ? 138 : 0, bar?.right ?? 0),
    height: Math.max(48, bar?.height ?? 0),
  };
}

// Only called after ShellApi.events accepts the event. Older shells have no notices.
export function noticeOf(event: unknown) {
  if (
    !event ||
    typeof event !== "object" ||
    !("type" in event) ||
    event.type !== "notice" ||
    !("taskId" in event) ||
    typeof event.taskId !== "string" ||
    !event.taskId ||
    !("title" in event) ||
    typeof event.title !== "string" ||
    !("body" in event) ||
    typeof event.body !== "string"
  )
    return;
  // The shared toast is one line. Keep its action in reach even for long titles.
  const brief = (value: string, max: number) => {
    const chars = Array.from(value.trim().slice(0, max * 2 + 1));
    return chars.length <= max ? chars.join("") : `${chars.slice(0, max).join("")}…`;
  };
  const message = [brief(event.title, 20), brief(event.body, 36)].filter(Boolean).join("  ");
  if (!message) return;
  return { taskId: event.taskId, message };
}
