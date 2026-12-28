import type { Task, Turn } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { text } from "../../app/text.ts";
import { useAction } from "../../composer/actions.ts";
import { issue } from "../../composer/model.ts";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { t } from "./text.ts";

export function backupWarning(turn?: Turn, task?: Task) {
  const reason = turn?.backupSkipped ?? task?.backupSkipped;
  if (reason) return `${t.skipWhy[reason]}。${text.noUndo}`;
  if (turn?.noBackup) return text.noUndo;
}

export function TurnNotice({ task, turn }: { task: Task; turn?: Turn }) {
  const copying = useApp((s) => s.details.get(task.taskId)?.progress?.copying);
  const preparing = task.workspace.kind === "copy" && task.workspace.state === "preparing";
  const warning = backupWarning(turn, task);
  const wake = task.wakeReason && t.wake[task.wakeReason];
  const skip = task.backingUp && !task.recording && !preparing && !copying;
  if (!warning && !wake && !skip) return null;
  return (
    <div className="oc-turn-notice t12" role="status">
      {wake && (
        <span className="f k2">
          <Icon name="clock" size="s" />
          {wake}
        </span>
      )}
      {warning && <span className="am">{warning}</span>}
      {skip && <SkipBackup key={task.turnId} task={task} plan={turn?.mode === "plan"} />}
    </div>
  );
}
function SkipBackup({ task, plan }: { task: Task; plan: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const { engine } = useClient();
  const { pending, run } = useAction();
  const store = useStore();
  const skip = () =>
    void run(async () => {
      const fresh = store.get().tasks.get(task.taskId);
      if (!fresh?.backingUp || fresh.turnId !== task.turnId) throw new Error("backup_not_running");
      await issue(engine, { type: "skip_backup", taskId: task.taskId });
      setConfirm(false);
    });
  return (
    <>
      <Button size="sm" kind="outline" onClick={() => setConfirm(true)}>
        {t.skipBackup}
      </Button>
      {confirm && (
        <Sheet
          label={t.confirmSkip}
          onClose={() => {
            if (!pending) setConfirm(false);
          }}
        >
          <h3>{t.confirmSkip}</h3>
          <p>
            {t.skipHint}
            {plan && t.skipPlan}
          </p>
          <div className="f">
            <Button disabled={pending} onClick={() => setConfirm(false)}>
              {t.waitBackup}
            </Button>
            <Button kind="danger" disabled={pending} onClick={skip}>
              {pending && <Spinner />}
              {t.skipBackup}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
