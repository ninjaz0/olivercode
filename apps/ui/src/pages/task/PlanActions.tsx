import type { Entry, Task } from "@olivercode/contracts";
import { useClient } from "../../app/client.tsx";
import { currentRoute, go } from "../../app/route.ts";
import { useApp, useStore } from "../../app/store.ts";
import { useAction } from "../../composer/actions.ts";
import { draftFor } from "../../composer/draft.ts";
import { issue, once } from "../../composer/model.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { workspaceReady } from "./side.ts";
import { t } from "./text.ts";
import { proposal } from "./timeline.ts";

// The board and the task can show the same entry. A receipt can arrive a frame
// before the store publishes the new task, after the in-flight lock was released.
const handled = new WeakSet<Entry>();
export function PlanActions({ task, where }: { task: Task; where: "task" | "cell" | "todo" }) {
  const client = useClient();
  const { taskId } = task;
  const store = useStore();
  const entry = useApp((s) => proposal(task, s.details.get(taskId)?.entries));
  const supported = useApp((s) => s.agents.get(task.agentId)?.status.capabilities.plan);
  const { pending, run } = useAction();
  if (!entry || !supported || !workspaceReady(task) || task.box === "archived") return null;
  const { entryId } = entry;
  const decide = (action: "edit" | "do" | "new") =>
    void run(() =>
      once(client.engine, JSON.stringify(["plan", taskId, entryId]), async () => {
        const state = store.get();
        const current = state.tasks.get(taskId);
        if (
          !current ||
          current.box === "archived" ||
          !workspaceReady(current) ||
          proposal(current, state.details.get(taskId)?.entries) !== entry ||
          handled.has(entry)
        )
          return;
        const previous = currentRoute();
        const newTaskId = action === "new" ? crypto.randomUUID() : undefined;
        if (action === "edit") {
          await issue(client.engine, { type: "dismiss_plan", taskId, entryId });
          const draft = draftFor(client, taskId);
          draft.patch({ plan: true });
          if (currentRoute() === previous) {
            if (where !== "task") go({ page: "task", taskId, entryId });
            draft.requestFocus(where !== "task");
          }
        } else {
          await issue(client.engine, { type: "accept_plan", taskId, entryId, newTaskId });
          draftFor(client, taskId).patch({ plan: undefined });
          if (newTaskId && currentRoute() === previous) go({ page: "task", taskId: newTaskId });
        }
        handled.add(entry);
      }),
    );
  const size = where === "task" ? undefined : "sm";
  return (
    <>
      {where === "cell" ? (
        <Button size={size} kind="outline" onClick={() => go({ page: "task", taskId, entryId })}>
          {t.planSee}
        </Button>
      ) : (
        <Button size={size} disabled={pending} onClick={() => decide("edit")}>
          {t.planEdit}
        </Button>
      )}
      {where === "task" && (
        <Button disabled={pending} onClick={() => decide("new")}>
          {t.planNew}
        </Button>
      )}
      <Button size={size} kind="primary" disabled={pending} onClick={() => decide("do")}>
        {pending && <Spinner />}
        {t.planDo}
      </Button>
    </>
  );
}
