import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useOwners } from "../../app/ownership.ts";
import { useApp } from "../../app/store.ts";
import { Button, Empty, Spinner } from "../../kit/basic.tsx";
import { shared } from "../settings/text.ts";
import { usePreferences } from "../settings/useAction.ts";
import { ApprovalProvider } from "./Approval.tsx";
import { Dispatch } from "./Dispatch.tsx";
import { boardColumns, boardGroups } from "./model.ts";
import { TaskCell } from "./TaskCell.tsx";
import { t } from "./text.ts";
import { WaitingList } from "./WaitingList.tsx";
import "./board.css";

export default function BoardPage() {
  const {
    settings: { board, codeFont },
    save,
    saving,
  } = usePreferences();
  const ready = useApp((s) => s.ready);
  const all = useApp((s) => s.tasks);
  const away = useOwners();
  const tasks = useMemo(
    () => (away.size ? new Map([...all].filter(([id]) => !away.has(id))) : all),
    [all, away],
  );
  const cells = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () => boardGroups(tasks, board.taskIds, board.arranged),
    [tasks, board.taskIds, board.arranged],
  );
  const latest = useRef({ board, groups, save });
  useLayoutEffect(() => {
    latest.current = { board, groups, save };
  }, [board, groups, save]);

  const select = useCallback((taskIds: string[]) => {
    const { save, board } = latest.current;
    return save({ board: { ...board, taskIds, arranged: true } });
  }, []);
  const remove = useCallback(
    (id: string) => void select(latest.current.groups.ids.filter((k) => k !== id)),
    [select],
  );
  const add = useCallback(
    (id: string) => {
      void select([id, ...latest.current.groups.ids.filter((k) => k !== id)]);
      if (cells.current) cells.current.scrollTop = 0;
    },
    [select],
  );

  if (!ready)
    return (
      <main className="board">
        <div className="pn board-empty">
          <Spinner />
          {shared.loading}
        </div>
      </main>
    );
  return (
    <main
      className="board"
      aria-label={t.board}
      style={codeFont ? ({ "--board-code-font": codeFont } as React.CSSProperties) : undefined}
    >
      <ApprovalProvider>
        <div
          className="cells"
          ref={cells}
          data-columns={boardColumns(groups.shown.length, board.columns)}
        >
          {groups.shown.map((task) => (
            <TaskCell key={task.taskId} task={task} remove={remove} saving={saving} />
          ))}
          {!groups.shown.length && (
            <div className="pn board-empty">
              <Empty>{groups.active.length ? t.hidden : t.empty}</Empty>
              {groups.active.length > 0 && (
                <Button
                  disabled={saving}
                  onClick={() => void select(groups.active.map((task) => task.taskId))}
                >
                  {t.all}
                </Button>
              )}
            </div>
          )}
        </div>
        <WaitingList groups={groups} add={add} saving={saving} />
      </ApprovalProvider>
      <Dispatch onStarted={add} saving={saving} />
    </main>
  );
}
