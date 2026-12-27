import type { Command, Task } from "@olivercode/contracts";
import { useClient } from "../../app/client.tsx";
import { useApp, useStore, useTaskDetail } from "../../app/store.ts";
import { useAction } from "../settings/useAction.ts";
import { type PendingEntry, pendingEntry, replyOnce } from "./model.ts";
import { t } from "./text.ts";

export function useConversation(taskId: string) {
  const detail = useTaskDetail(taskId);
  const store = useStore();
  const failed = useApp((s) => !!s.detailErrors?.has(taskId));
  return { detail, failed, retry: () => void store.open(taskId) };
}

type Reply =
  | Pick<Extract<Command, { type: "approve" }>, "type" | "optionId">
  | Pick<Extract<Command, { type: "answer" }>, "type" | "answer">;
export function useReply(task: Task, entry: PendingEntry) {
  const { engine } = useClient();
  const store = useStore();
  const { busy, run } = useAction(entry, t.stale);
  function send(reply: Reply) {
    return run(async () => {
      // Store events precede React's next frame. Never answer a changed request from a stale button.
      const state = store.get();
      const current = state.tasks.get(task.taskId);
      const entries = state.details.get(task.taskId)?.entries;
      if (
        state.syncError ||
        !current ||
        state.projects.get(current.projectDir)?.recoveryPending ||
        current.workDir !== task.workDir ||
        !entries ||
        pendingEntry(current, entries) !== entry
      )
        throw new Error("stale_request");
      const requestId =
        entry.kind === "approval" ? entry.approval.requestId : entry.question.requestId;
      await replyOnce(engine, { taskId: task.taskId, requestId, ...reply });
    }, true);
  }
  return { busy, send };
}
