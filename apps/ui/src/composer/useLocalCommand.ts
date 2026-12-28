import type { Task } from "@olivercode/contracts";
import { useClient } from "../app/client.tsx";
import { currentRoute, go } from "../app/route.ts";
import { useStore } from "../app/store.ts";
import { useToast } from "../kit/overlay.tsx";
import { openContext } from "../pages/task/ContextSheet.tsx";
import { sideThread } from "../pages/task/side.ts";
import { useAction } from "./actions.ts";
import type { DraftStore } from "./draft.ts";
import { consume, goalAction, localCommand } from "./local.ts";
import { issue, once } from "./model.ts";
import { words } from "./text.ts";

export function useLocalCommand({
  task,
  draft,
  secret,
  plan,
  side,
  dismiss,
}: {
  task?: Task;
  draft: DraftStore;
  secret: () => void;
  plan?: () => void;
  side?: () => void;
  dismiss: () => void;
}) {
  const store = useStore(),
    client = useClient(),
    toast = useToast();
  const { run } = useAction();
  return () => {
    const original = draft.get();
    const cmd = localCommand(original.text);
    if (!cmd || (original.editing && cmd.action !== "secret")) return false;
    dismiss();
    const { action, rest } = cmd;
    if (action === "secret") {
      consume(draft, original);
      secret();
      return true;
    }
    if (action === "plan") {
      if (plan) {
        consume(draft, original, rest);
        plan();
      } else toast(words.planUnsupported);
      return true;
    }
    if (!task) {
      if (action === "goal" && !rest) {
        consume(draft, original, `/${words.goal} `);
      } else toast(words.taskFirst);
      return true;
    }
    const { taskId } = task;
    const source = currentRoute();
    if (action === "context") {
      consume(draft, original, rest);
      openContext(taskId);
    } else if (action === "goal") {
      consume(draft, original);
      toast(task.goal ? words.currentGoal(task.goal.text) : words.noGoal);
    } else if (action === "side") {
      if (!side) {
        toast(words.cannotAsk);
        return true;
      }
      void run(async () => {
        const { selection } = sideThread(client, task, store.get().sides);
        await selection.ready;
        const target = sideThread(client, task, store.get().sides).draft;
        await target.ready;
        if (currentRoute() !== source || draft.get().text !== original.text) return;
        if (rest) {
          const end = target.get().text.length;
          target.insert((end ? "\n" : "") + rest, end, end);
        }
        consume(draft, original);
        side();
        target.requestFocus(true);
      });
    } else if (action === "fork") {
      void run(
        () =>
          once(client.engine, JSON.stringify(["fork", taskId]), async () => {
            const newTaskId = crypto.randomUUID();
            await issue(client.engine, { type: "branch", taskId, newTaskId, completedOnly: true });
            consume(draft, original, rest);
            if (currentRoute() === source) go({ page: "task", taskId: newTaskId });
          }),
        words.noReply,
      );
    } else if (!task.goal) {
      toast(words.noGoal);
    } else {
      void run(async () => {
        await issue(client.engine, goalAction(task, action));
        consume(draft, original);
      });
    }
    return true;
  };
}
