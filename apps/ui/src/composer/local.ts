import type { Task } from "@olivercode/contracts";
import type { DraftStore } from "./draft.ts";

export function localCommand(text: string) {
  const parts = /^\/(secret|context|side|btw|fork|plan|goal|目标)(?:\s+([\s\S]*))?$/iu.exec(
    text.trim(),
  );
  if (!parts) return;
  const word = parts[1]?.toLowerCase(),
    rest = parts[2]?.trim() ?? "";
  if (word === "secret") return { action: "secret" as const, rest: "" };
  if (word === "goal" || word === "目标") {
    if (!rest) return { action: "goal" as const, rest };
    const action = rest.toLowerCase();
    if (action === "clear" || action === "pause" || action === "resume")
      return { action, rest } as const;
    return;
  }
  if (word === "plan") return { action: "plan" as const, rest };
  if (word === "btw" || word === "side") return { action: "side" as const, rest };
  if (word === "fork" || word === "context") return { action: word, rest } as const;
}
export function goalAction(task: Task, action: "pause" | "clear" | "resume") {
  if (action === "clear") return { type: "set_goal", taskId: task.taskId, goal: null } as const;
  return { type: "pause_goal", taskId: task.taskId, paused: action === "pause" } as const;
}
export function consume(draft: DraftStore, original: ReturnType<DraftStore["get"]>, rest = "") {
  if (draft.get().text !== original.text) return;
  draft.insert(rest, 0, original.text.length);
}
