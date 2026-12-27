import type { Command, Task } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp, useStore, useTaskDetail } from "../../app/store.ts";
import { issue } from "../settings/operations.ts";
import { useAction } from "../settings/useAction.ts";
import { type PendingEntry, pendingEntry } from "./model.ts";
import { t } from "./text.ts";

export function useConversation(taskId: string) {
  const detail = useTaskDetail(taskId);
  const store = useStore();
  const ready = useApp((s) => s.ready);
  const [failed, setFailed] = useState(false);
  const loaded = Boolean(detail);
  useEffect(() => {
    if (!ready || loaded) return;
    let active = true;
    // open() shares the promise started by useTaskDetail, which exposes only the data.
    void store.open(taskId).then(
      () => {
        if (active && !store.get().details.has(taskId)) setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [taskId, store, ready, loaded]);
  return {
    detail,
    failed,
    retry: () => {
      setFailed(false);
      void store.open(taskId).then(
        () => setFailed(!store.get().details.has(taskId)),
        () => setFailed(true),
      );
    },
  };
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
        !current ||
        current.workDir !== task.workDir ||
        !entries ||
        pendingEntry(current, entries) !== entry
      )
        throw new Error("stale_request");
      const requestId =
        entry.kind === "approval" ? entry.approval.requestId : entry.question.requestId;
      await issue(engine, { taskId: task.taskId, requestId, ...reply });
    }, true);
  }
  return { busy, send };
}
