import type { Task, Turn } from "@olivercode/contracts";
import { memo, type RefObject, useEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { batches } from "../../app/batches.ts";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { agentIcon, TaskTime } from "../../app/shared.tsx";
import { isWaiting, statusOf, taskFailure } from "../../app/status.ts";
import { useApp } from "../../app/store.ts";
import { text as appText } from "../../app/text.ts";
import { clock as timeOf } from "../../app/time.ts";
import {
  Button,
  Done,
  Failed,
  Icon,
  IconButton,
  LineCount,
  Meter,
  Spinner,
  Waiting,
} from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import {
  RecoveryBanner,
  RedoDialog,
  UndoDialog,
  useRestoreStatus,
} from "../../panels/ChangesPanel.tsx";
import { useTerminals } from "../../panels/TerminalPanel/sessions.ts";
import { previewAddress } from "../../panels/WebPanel/address.ts";
import { baseName, issue } from "../settings/operations.ts";
import { shared } from "../settings/text.ts";
import { useAction } from "../settings/useAction.ts";
import { canPut, PickButton } from "../task/CopyActions.tsx";
import { HelpersBadge } from "../task/Helpers/index.tsx";
import { h } from "../task/Helpers/text.ts";
import { PlanActions } from "../task/PlanActions.tsx";
import { relativeLabel } from "../task/path.ts";
import { t as taskText } from "../task/text.ts";
import { proposal } from "../task/timeline.ts";
import { Activity } from "./Activity.tsx";
import { ApprovalActions } from "./Approval.tsx";
import { type PendingEntry, pendingEntry } from "./model.ts";
import { QuestionActions } from "./Question.tsx";
import { t } from "./text.ts";
import { useConversation } from "./useRequest.ts";

export function Badge({ task }: { task: Task }) {
  const { tone, text } = statusOf(task);
  return (
    <span className="f" title={text} role="img" aria-label={text}>
      {tone === "wait" ? (
        <Waiting />
      ) : tone === "done" ? (
        <Done />
      ) : tone === "run" ? (
        <Spinner />
      ) : tone === "bad" ? (
        <Failed />
      ) : (
        <Icon name="clock" size="s" />
      )}
    </span>
  );
}

export function AgentIcon({ id }: { id: string }) {
  return <Icon name={agentIcon(id)} />;
}

export function Reading({ failed, retry }: { failed: boolean; retry: () => void }) {
  return (
    <div className="board-reading">
      {failed ? (
        <>
          {t.readFailed}
          <Button size="sm" onClick={retry}>
            {shared.retry}
          </Button>
        </>
      ) : (
        <>
          <Spinner />
          {shared.loading}
        </>
      )}
    </div>
  );
}

function Progress({ task, turn }: { task: Task; turn?: Turn }) {
  const steps = turn?.steps ?? [];
  const step = steps.findIndex((s) => s.status === "in_progress");
  const progress =
    task.progress ??
    (step >= 0
      ? { current: step + 1, total: steps.length, label: steps[step]?.content }
      : undefined);
  return progress?.total ? (
    <>
      <b className="n">
        {progress.current}/{progress.total}
      </b>
      <Meter percent={(100 * (progress.current - 0.5)) / progress.total} width={96} />
      <span className="k2 el" title={progress.label}>
        {relativeLabel(task.workDir, progress.label ?? "")}
      </span>
    </>
  ) : (
    <span className="k2 el">
      {progress?.label ? relativeLabel(task.workDir, progress.label ?? "") : statusOf(task).text}
    </span>
  );
}

function useQuotaReset(task: Task) {
  const reset = task.state === "quota_exhausted" && task.resetsAt ? Date.parse(task.resetsAt) : 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!(reset > now)) return;
    const delay = Math.min(Math.max(1, reset - Date.now() + 1), 2_147_483_647);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [reset, now]);
  return reset > now ? reset : 0;
}

function RestoreButtons({ task, turn, blocked }: { task: Task; turn: Turn; blocked: boolean }) {
  // A turn event can precede the final receipt. Keep the chosen dialog mounted
  // through that update, even if the newly available action is its opposite.
  const [dialog, setDialog] = useState<"undo" | "redo">();
  const props = { task, turnId: turn.turnId, onClose: () => setDialog(undefined) };
  return (
    <>
      {!turn.undone && (
        <Button size="sm" kind="outline" disabled={blocked} onClick={() => setDialog("undo")}>
          {t.undo}
        </Button>
      )}
      {turn.canRedo && (
        <Button size="sm" kind="outline" disabled={blocked} onClick={() => setDialog("redo")}>
          {t.redo}
        </Button>
      )}
      {dialog === "undo" && <UndoDialog {...props} />}
      {dialog === "redo" && <RedoDialog {...props} />}
    </>
  );
}

function Summary({ files, additions, deletions }: NonNullable<Task["summary"]>) {
  const total = additions + deletions;
  const blocks = Math.min(5, total);
  const green = additions
    ? Math.min(deletions ? 4 : 5, Math.max(1, Math.round((5 * additions) / total)), additions)
    : 0;
  return (
    <>
      <b className="n el" title={t.fileCount(files)}>
        {t.fileCount(files)}
      </b>
      <LineCount added={additions} removed={deletions} />
      {total > 0 && (
        <span className="sq" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((i) => (
            <b key={i} className={i > blocks ? "" : i <= green ? "a" : "d"} />
          ))}
        </span>
      )}
    </>
  );
}

function ViewButtons({ task }: { task: Task }) {
  const { taskId, state } = task;
  const { sessions } = useTerminals(task);
  const preview = previewAddress(sessions);
  const done = state === "completed";
  return (
    <>
      {done && (
        <Button
          size="sm"
          kind={preview ? "outline" : "primary"}
          onClick={() => go({ page: "task", taskId, panel: "changes" })}
        >
          {t.diff}
        </Button>
      )}
      {preview && (
        <Button
          size="sm"
          kind={done ? "primary" : "outline"}
          onClick={() => go({ page: "task", taskId, panel: "web", path: preview })}
        >
          {done ? t.result : t.preview}
        </Button>
      )}
    </>
  );
}

const Footer = memo(function Footer({
  task,
  entry,
  turn,
  box,
  blocked,
}: {
  task: Task;
  entry?: PendingEntry;
  turn?: Turn;
  blocked: boolean;
  box: RefObject<HTMLElement | null>;
}) {
  const { engine } = useClient();
  const { settings } = useSettings();
  const { taskId, state, summary } = task;
  const ahead = useApp((s) => (task.waitingFor ? s.tasks.get(task.waitingFor)?.title : undefined));
  const reset = useQuotaReset(task);
  const plan = useApp((s) => proposal(task, s.details.get(taskId)?.entries));
  const canPlan = useApp((s) => s.agents.get(task.agentId)?.status.capabilities.plan);
  const batchId = task.batchId;
  const pick = useApp((s) => !!batchId && canPut(task) && batches(s.tasks).has(batchId));
  const stop = state === "running" || state === "queued";
  const { busy, run } = useAction(task, stop ? t.stopFailed : t.resumeFailed);
  const open = () => go({ page: "task", taskId });
  const failure = state === "failed" && taskFailure(task.reason);
  if (task.recording)
    return (
      <span className="f k2">
        <Spinner />
        {statusOf(task).text}
      </span>
    );
  if (plan && canPlan && !blocked && !task.folderMissing)
    return (
      <>
        <b className="am el">{taskText.planReady}</b>
        <span className="sp" />
        <PlanActions task={task} where="cell" />
      </>
    );
  if (
    task.folderMissing ||
    (isWaiting(task) && (!entry || blocked)) ||
    (failure && failure.action !== "continue" && failure.action !== "retry")
  )
    return (
      <>
        <b className={cx("el", failure ? "rd" : "am")}>{statusOf(task).text}</b>
        <span className="sp" />
        <Button size="sm" onClick={open}>
          {task.secret ? h.fill : state === "login_required" ? t.login : t.open}
        </Button>
      </>
    );
  if (entry?.kind === "approval")
    return <ApprovalActions key={entry.entryId} task={task} entry={entry} box={box} compact />;
  if (entry?.kind === "question")
    return <QuestionActions key={entry.entryId} task={task} entry={entry} compact />;
  if (state === "completed")
    return (
      <>
        {turn?.undone ? (
          <span className="k2">{t.undone}</span>
        ) : turn?.undonePaths.length ? (
          <span className="k2 el" title={t.partialUndo(turn.undonePaths.length)}>
            {t.partialUndo(turn.undonePaths.length)}
          </span>
        ) : summary ? (
          <Summary {...summary} />
        ) : (
          <b className="gr">{t.done}</b>
        )}
        <span className="sp" />
        {pick && batchId && !turn?.undone && !blocked ? (
          <>
            <Button size="sm" onClick={() => go({ page: "batch", batchId })}>
              {t.compare}
            </Button>
            <PickButton task={task} />
          </>
        ) : (
          <>
            {turn && !turn.noBackup && (
              <RestoreButtons key={turn.turnId} task={task} turn={turn} blocked={blocked} />
            )}
            {!turn?.undone && <ViewButtons key={task.workDir} task={task} />}
          </>
        )}
      </>
    );
  return (
    <>
      {task.workspace.kind === "copy" && task.workspace.state === "preparing" ? (
        <span className="f k2">
          <Spinner />
          {taskText.copying}
        </span>
      ) : state === "running" ? (
        <Progress task={task} turn={turn} />
      ) : state === "queued" ? (
        <>
          <span className="k3">
            <Icon name="clock" size="s" />
          </span>
          <span className="k2 el" title={t.queue(ahead || t.previousTask)}>
            {t.queue(ahead || t.previousTask)}
          </span>
        </>
      ) : (
        <span className={cx("el", state === "failed" ? "rd b" : "k2")}>
          {reset ? t.recoverAt(timeOf(reset, settings.clock)) : statusOf(task).text}
        </span>
      )}
      <span className="sp" />
      {state === "running" && <ViewButtons key={task.workDir} task={task} />}
      <Button
        size="sm"
        kind={stop ? undefined : "primary"}
        disabled={busy || reset > 0 || (blocked && !stop)}
        onClick={() => void run(() => issue(engine, { type: stop ? "stop" : "continue", taskId }))}
      >
        {busy && <Spinner />}
        {state === "queued" ? t.cancelQueue : stop ? t.stop : t.resume}
      </Button>
    </>
  );
});

export const TaskCell = memo(function TaskCell({
  task,
  remove,
  saving,
}: {
  task: Task;
  remove: (id: string) => void;
  saving: boolean;
}) {
  const { taskId } = task;
  const { detail, failed, retry } = useConversation(taskId);
  const { blocked } = useRestoreStatus(task.projectDir);
  const entry = detail && pendingEntry(task, detail.entries);
  const box = useRef<HTMLElement>(null);
  return (
    <section
      aria-label={task.title || shared.untitled}
      className={cx("cell pn", (isWaiting(task) || blocked) && "w8")}
    >
      <div className="ch">
        <span className="av" title={agentName(task.agentId)}>
          <AgentIcon id={task.agentId} />
        </span>
        <button
          type="button"
          className="ti"
          title={task.projectDir}
          onClick={() => go({ page: "task", taskId })}
        >
          <b className="el">{relativeLabel(task.workDir, task.title || shared.untitled)}</b>
          <span className="el k3 t12">
            {task.batchId && (
              <span className="bl">
                {appText.batchHint(task.batchId)} · {agentName(task.agentId)} ·{" "}
              </span>
            )}
            {baseName(task.projectDir)}
            {task.workspace.kind === "copy" && ` · ${taskText.copyTag}`}
          </span>
        </button>
        <span className="sp" />
        <HelpersBadge task={task} />
        <Badge task={task} />
        <TaskTime task={task} />
        <IconButton
          size="sm"
          icon="x"
          label={t.remove}
          disabled={saving}
          onClick={() => remove(taskId)}
        />
      </div>
      <RecoveryBanner projectDir={task.projectDir} />
      {detail ? (
        <Activity task={task} detail={detail} entry={entry} box={box} />
      ) : (
        <Reading failed={failed} retry={retry} />
      )}
      <div className="cf">
        <Footer
          task={task}
          blocked={blocked}
          entry={entry}
          turn={detail?.turns.findLast((turn) => turn.turnId === task.turnId)}
          box={box}
        />
      </div>
    </section>
  );
});
