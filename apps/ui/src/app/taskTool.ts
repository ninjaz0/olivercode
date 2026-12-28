import type { Task } from "@olivercode/contracts";
import { openAsTool } from "../pages/tools/openAsTool.ts";
import { currentRoute } from "./route.ts";
import type { AppStore } from "./store.ts";

export async function openTaskAsTool(store: Pick<AppStore, "open" | "get">, task: Task) {
  const from = currentRoute();
  await store.open(task.taskId);
  if (currentRoute() !== from) return;
  const { tasks, details } = store.get();
  const current = tasks.get(task.taskId);
  if (!current) throw new Error("not_found");
  if (current.state !== "completed" || current.turnId !== task.turnId) throw new Error("changed");
  // A template starts with the original request only, never the reply or attachments.
  const entry = details
    .get(task.taskId)
    ?.entries.find((e) => e.taskId === task.taskId && e.kind === "message" && e.role === "user");
  const text =
    details.get(task.taskId)?.page?.firstPrompt ??
    (entry?.kind === "message" ? entry.text : undefined);
  if (text === undefined) throw new Error("missing_request");
  openAsTool({
    title: current.title,
    text,
    agentId: current.agentId,
    permission: current.permission,
  });
}
