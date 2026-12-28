import type { Task } from "@olivercode/contracts";
import { memo, useRef } from "react";
import { BatchRow } from "../../app/BatchRow.tsx";
import { go, useRoute } from "../../app/route.ts";
import { TaskTime } from "../../app/shared.tsx";
import { isWaiting } from "../../app/status.ts";
import { text } from "../../app/text.ts";
import { Button, Empty, IconButton, LineCount } from "../../kit/basic.tsx";
import { RecoveryBanner, useRestoreStatus } from "../../panels/ChangesPanel.tsx";
import { FlowWaiting, usePending } from "../auto/flows/Waiting.tsx";
import { shared } from "../settings/text.ts";
import { h } from "../task/Helpers/text.ts";
import { MarkdownText } from "../task/MarkdownText.tsx";
import { PlanActions } from "../task/PlanActions.tsx";
import { relativeLabel } from "../task/path.ts";
import { t as taskText } from "../task/text.ts";
import { proposal } from "../task/timeline.ts";
import { ApprovalActions, ApprovalSummary } from "./Approval.tsx";
import { type boardGroups, pendingEntry } from "./model.ts";
import { QuestionActions } from "./Question.tsx";
import { Badge, Reading } from "./TaskCell.tsx";
import { t } from "./text.ts";
import { useConversation } from "./useRequest.ts";

interface TodoProps {
  task: Task;
  restore?: (id: string) => void;
  saving: boolean;
}
export const Todo = memo(function Todo({ task, restore, saving }: TodoProps) {
  const { detail, failed, retry } = useConversation(task.taskId);
  const { blocked } = useRestoreStatus(task.projectDir);
  const plan = proposal(task, detail?.entries);
  const entry = detail && pendingEntry(task, detail.entries);
  const box = useRef<HTMLElement>(null);
  const open = () => go({ page: "task", taskId: task.taskId });
  return (
    <div className="todo">
      <button type="button" className="k3 t12 el" title={task.title} onClick={open}>
        {task.delegate && `${h.help} · `}
        {task.batchId && `${text.batchHint(task.batchId)} · `}
        {relativeLabel(task.workDir, task.title || shared.untitled)}
      </button>
      {restore && (
        <IconButton
          className="board-return"
          label={t.restore}
          size="sm"
          icon="plus"
          disabled={saving}
          onClick={() => restore(task.taskId)}
        />
      )}
      {blocked ? (
        <RecoveryBanner projectDir={task.projectDir} />
      ) : !detail ? (
        <Reading failed={failed} retry={retry} />
      ) : task.secret ? (
        <>
          <h4>{h.request}</h4>
          <Button size="sm" kind="primary" onClick={open}>
            {h.fill}
          </Button>
        </>
      ) : plan?.markdown ? (
        <>
          <h4>{taskText.planReady}</h4>
          <div className="board-plan">
            <MarkdownText text={plan.markdown} />
          </div>
          <div className="f board-approval-buttons">
            <PlanActions task={task} where="todo" />
          </div>
        </>
      ) : entry?.kind === "approval" ? (
        <>
          <ApprovalSummary approval={entry.approval} cwd={task.workDir} box={box} />
          <div className="f board-approval-buttons">
            <ApprovalActions key={entry.entryId} task={task} entry={entry} box={box} />
          </div>
        </>
      ) : entry?.kind === "question" ? (
        <QuestionActions key={entry.entryId} task={task} entry={entry} />
      ) : (
        <>
          <h4>
            {relativeLabel(
              task.workDir,
              task.pending ?? (task.state === "login_required" ? t.login : t.waiting),
            )}
          </h4>
          <Button size="sm" kind="primary" onClick={open}>
            {task.state === "login_required" ? t.login : t.open}
          </Button>
        </>
      )}
    </div>
  );
});

export function WaitingList({
  groups,
  add,
  saving,
}: {
  groups: ReturnType<typeof boardGroups>;
  add: (id: string) => void;
  saving: boolean;
}) {
  const { waiting, hidden, next, done, selected } = groups;
  const pending = usePending();
  const waitCount = waiting.length + pending.length;
  const route = useRoute();
  const notice = route.page === "board" ? route.notice : undefined;
  const others = hidden.filter(
    (task) => !isWaiting(task) && task.state !== "queued" && task.state !== "completed",
  );
  function mini(task: Task) {
    return (
      <div key={task.taskId} className="fr">
        <button
          type="button"
          className="board-mini"
          title={task.title}
          onClick={() => go({ page: "task", taskId: task.taskId })}
        >
          <Badge task={task} />
          <span className="el">
            {task.batchId && `${text.batchHint(task.batchId)} · `}
            {relativeLabel(task.workDir, task.title || shared.untitled)}
          </span>
        </button>
        {!selected.has(task.taskId) ? (
          <IconButton
            label={t.restore}
            size="sm"
            icon="plus"
            disabled={saving}
            onClick={() => add(task.taskId)}
          />
        ) : task.state === "completed" && task.summary ? (
          <LineCount added={task.summary.additions} removed={task.summary.deletions} />
        ) : (
          <TaskTime task={task} />
        )}
      </div>
    );
  }
  return (
    <aside className="pn board-waiting" aria-label={t.waiting}>
      <div className="ph">
        <b>{t.waiting}</b>
        {waitCount > 0 && <span className="num n">{waitCount}</span>}
      </div>
      {notice && (
        <div className="ln w board-notice" role="alert">
          <span className="sp">{notice}</span>
          <IconButton
            icon="x"
            size="sm"
            label={taskText.close}
            onClick={() => go({ page: "board" })}
          />
        </div>
      )}
      <div className="pb">
        <FlowWaiting items={pending} />
        {groups.cards.map((task) =>
          "members" in task ? (
            <BatchRow key={task.id} batch={task} />
          ) : (
            <Todo
              key={task.taskId}
              task={task}
              restore={task.delegate || selected.has(task.taskId) ? undefined : add}
              saving={saving}
            />
          ),
        )}
        {!waitCount && <Empty>{t.nothing}</Empty>}
      </div>
      <div className="board-lists">
        {others.length > 0 && (
          <>
            <div className="gh">{t.hiddenList}</div>
            {others.map(mini)}
          </>
        )}
        {next.length > 0 && (
          <>
            <div className="gh">{t.next}</div>
            {next.map(mini)}
          </>
        )}
        <div className="gh">{t.done}</div>
        {done.map(mini)}
        {!done.length && <div className="k3">{t.none}</div>}
      </div>
    </aside>
  );
}
