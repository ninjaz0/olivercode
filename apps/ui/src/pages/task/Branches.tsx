import type { Task, Turn } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Dialog } from "../../app/Dialog.tsx";
import { isAway, useAway } from "../../app/ownership.ts";
import { currentRoute, go } from "../../app/route.ts";
import { useApp, useStore } from "../../app/store.ts";
import { useAction } from "../../composer/actions.ts";
import { draftFor } from "../../composer/draft.ts";
import { issue, once } from "../../composer/model.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { appendConclusion } from "./conclusion.ts";
import { t } from "./text.ts";

export function SideBranch({ side, entryId }: { side: Task; entryId: string }) {
  const { engine } = useClient();
  const { run, pending } = useAction();
  const projects = useApp((s) => s.projects);
  const [dir, setDir] = useState<string>();
  if (side.state !== "completed") return null;
  const available = [...projects.values()].filter(
    (p) => p.trusted && !p.missing && !p.recoveryPending,
  );
  const submit = () =>
    void run(async () => {
      if (!dir) return;
      const route = currentRoute();
      await once(engine, JSON.stringify(["branch", side.taskId, entryId]), async () => {
        const newTaskId = crypto.randomUUID();
        await issue(engine, {
          type: "branch",
          taskId: side.taskId,
          newTaskId,
          entryId,
          sideProject: dir,
        });
        setDir(undefined);
        if (route === currentRoute()) go({ page: "task", taskId: newTaskId });
      });
    });
  return (
    <>
      <Button size="sm" onClick={() => setDir(side.projectDir)}>
        {t.branch}
      </Button>
      {dir && (
        <Dialog
          title={t.sideBranch}
          body={t.sideBranchHint}
          confirm={t.branch}
          busy={pending}
          disabled={!available.some((p) => p.projectDir === dir)}
          onClose={() => setDir(undefined)}
          onConfirm={submit}
        >
          <label className="f oc-side-project">
            {t.chooseProject}
            <select
              className="fld sm el"
              dir="ltr"
              aria-label={t.chooseProject}
              value={dir}
              onChange={(e) => setDir(e.currentTarget.value)}
            >
              {available.map((p) => (
                <option key={p.projectDir} value={p.projectDir}>
                  {p.projectDir}
                </option>
              ))}
            </select>
          </label>
        </Dialog>
      )}
    </>
  );
}
export function ReturnConclusion({
  task,
  original,
  turn,
}: {
  task: Task;
  original: Task;
  turn?: Turn;
}) {
  const client = useClient();
  const store = useStore();
  const { run, pending } = useAction();
  const answer = useApp((s) =>
    s.details
      .get(task.taskId)
      ?.entries.findLast(
        (e) =>
          e.turnId === task.turnId &&
          e.kind === "message" &&
          e.role === "assistant" &&
          !e.background &&
          e.text.trim(),
      ),
  );
  const away = useAway(original.taskId);
  if (
    task.state !== "completed" ||
    !turn ||
    turn.undone ||
    turn.undonePaths.length ||
    original.box === "archived" ||
    answer?.kind !== "message" ||
    !task.startedAt
  )
    return null;
  const back = () =>
    void run(async () => {
      const route = currentRoute();
      const draft = draftFor(client, original.taskId);
      await draft.ready;
      const result = await client.engine.request({
        type: "reply",
        taskId: task.taskId,
        entryId: answer.entryId,
      });
      const state = store.get();
      const latest = state.tasks.get(task.taskId);
      const parent = state.tasks.get(original.taskId);
      const current = state.details.get(task.taskId)?.turns.find((r) => r.turnId === task.turnId);
      if (
        result.type !== "reply" ||
        !result.text.trim() ||
        latest?.state !== "completed" ||
        latest.turnId !== task.turnId ||
        !parent ||
        parent.box === "archived" ||
        !current ||
        current.undone ||
        current.undonePaths.length
      )
        throw new Error("changed");
      if (currentRoute() !== route || isAway(original.taskId)) return;
      appendConclusion(draft, result.text);
      go({ page: "task", taskId: original.taskId });
      draft.requestFocus(true);
    });
  return (
    <Button size="sm" onClick={back} disabled={pending || away}>
      {pending && <Spinner />}
      {t.backConclusion}
    </Button>
  );
}
