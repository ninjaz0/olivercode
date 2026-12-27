import type { Task } from "@olivercode/contracts";
import { memo, useRef, useState } from "react";
import { go } from "../../app/route.ts";
import { TaskTime } from "../../app/shared.tsx";
import { Button, Empty, IconButton, LineCount } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../../kit/overlay.tsx";
import { RecoveryBanner, useRestoreStatus } from "../../panels/ChangesPanel.tsx";
import { shared } from "../settings/text.ts";
import { ApprovalActions, ApprovalDetails } from "./Approval.tsx";
import { type boardGroups, pendingEntry } from "./model.ts";
import { QuestionActions } from "./Question.tsx";
import { Badge, Reading } from "./TaskCell.tsx";
import { t } from "./text.ts";
import { useConversation } from "./useRequest.ts";

const Todo = memo(function Todo({ task }: { task: Task }) {
  const { detail, failed, retry } = useConversation(task.taskId);
  const { blocked } = useRestoreStatus(task.projectDir);
  const entry = detail && pendingEntry(task, detail.entries);
  const box = useRef<HTMLElement>(null);
  const open = () => go({ page: "task", taskId: task.taskId });
  return (
    <div className="todo">
      <button type="button" className="k2 t12 el" title={task.title} onClick={open}>
        {task.title || shared.untitled}
      </button>
      {blocked ? (
        <RecoveryBanner projectDir={task.projectDir} />
      ) : !detail ? (
        <Reading failed={failed} retry={retry} />
      ) : entry?.kind === "approval" ? (
        <>
          <ApprovalDetails approval={entry.approval} cwd={task.workDir} box={box} />
          <div className="f board-approval-buttons">
            <ApprovalActions key={entry.entryId} task={task} entry={entry} box={box} />
          </div>
        </>
      ) : entry?.kind === "question" ? (
        <QuestionActions key={entry.entryId} task={task} entry={entry} />
      ) : (
        <>
          <h4>{task.pending ?? (task.state === "login_required" ? t.login : t.waiting)}</h4>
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
  const [anchor, setAnchor] = useState<Anchor>();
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
          <span className="el">{task.title || shared.untitled}</span>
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
        {waiting.length > 0 && <span className="num n">{waiting.length}</span>}
        <span className="sp" />
        {hidden.length > 0 && (
          <IconButton
            icon="plus"
            label={t.restore}
            disabled={saving}
            aria-expanded={!!anchor}
            onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
          />
        )}
        {anchor && (
          <Popover
            anchor={anchor}
            width={300}
            label={t.restore}
            align="end"
            onClose={() => setAnchor(undefined)}
          >
            <div className="lab">{t.hiddenList}</div>
            {hidden.map((task) => (
              <button
                type="button"
                className="mi"
                key={task.taskId}
                onClick={() => {
                  setAnchor(undefined);
                  add(task.taskId);
                }}
              >
                <Badge task={task} />
                <span className="el">{task.title || shared.untitled}</span>
              </button>
            ))}
          </Popover>
        )}
      </div>
      <div className="pb">
        {waiting.map((task) => (
          <Todo key={task.taskId} task={task} />
        ))}
        {!waiting.length && <Empty>{t.nothing}</Empty>}
      </div>
      <div className="board-lists">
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
