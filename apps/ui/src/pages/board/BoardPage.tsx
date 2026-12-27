import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useApp } from "../../app/store.ts";
import { Button, Empty, Icon, Segmented, Spinner } from "../../kit/basic.tsx";
import { shared } from "../settings/text.ts";
import { usePreferences } from "../settings/useAction.ts";
import { Dispatch } from "./Dispatch.tsx";
import { boardGroups } from "./model.ts";
import { TaskCell } from "./TaskCell.tsx";
import { t } from "./text.ts";
import { WaitingList } from "./WaitingList.tsx";
import "./board.css";

// The contract currently gives an untouched board and a deliberately empty one
// the same taskIds: []. Keep only that bit locally, never task names or IDs.
const emptyKey = "olivercode.board.cleared";
function cleared() {
  try {
    return localStorage.getItem(emptyKey) === "1";
  } catch {
    return false;
  }
}

export default function BoardPage() {
  const {
    settings: { board, textSize, motion },
    save,
    saving,
  } = usePreferences();
  const ready = useApp((s) => s.ready);
  const tasks = useApp((s) => s.tasks);
  const [empty, setEmpty] = useState(cleared);
  const cells = useRef<HTMLDivElement>(null);
  const [header, setHeader] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setHeader(document.querySelector(".pg-board .hd > div:first-child"));
  }, []);
  const groups = useMemo(
    () => boardGroups(tasks, board.taskIds, empty),
    [tasks, board.taskIds, empty],
  );
  const latest = useRef({ board, groups, save });
  useLayoutEffect(() => {
    latest.current = { board, groups, save };
  }, [board, groups, save]);

  const select = useCallback(async (taskIds: string[]) => {
    const old = cleared();
    const next = !taskIds.length;
    setEmpty(next);
    const { save, board } = latest.current;
    if (await save({ board: { ...board, taskIds } })) {
      try {
        if (next) localStorage.setItem(emptyKey, "1");
        else localStorage.removeItem(emptyKey);
      } catch {
        /* Storage may be disabled in the browser. */
      }
    } else setEmpty(old);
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
  const zoom = { small: 0.93, normal: 1, large: 1.1 }[textSize];
  const columns = (
    <div className="board-cols" aria-busy={saving}>
      <Segmented
        label={t.columns}
        size="sm"
        value={board.columns}
        options={[
          { value: 2, label: <Icon name="c2" size="s" />, title: t.two },
          { value: 3, label: <Icon name="c3" size="s" />, title: t.three },
        ]}
        onChange={(columns) => {
          if (board.columns !== columns) void save({ board: { ...board, columns } });
        }}
      />
    </div>
  );
  return (
    <main className="board" aria-label={t.board} style={{ zoom }} data-motion={motion}>
      {header && createPortal(columns, header)}
      <div className="cells" ref={cells} data-columns={board.columns}>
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
      <Dispatch onStarted={add} saving={saving} />
    </main>
  );
}
