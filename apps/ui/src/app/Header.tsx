import type { Task } from "@olivercode/contracts";
import { useState } from "react";
import { Button, Icon, IconButton, Segmented, Waiting } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../kit/overlay.tsx";
import { FlowWaiting, usePending } from "../pages/auto/flows/Waiting.tsx";
import { BatchRow } from "./BatchRow.tsx";
import { batches, waitingItems } from "./batches.ts";
import { go, useRoute } from "./route.ts";
import { useSettings } from "./settings.tsx";
import { Avatar, agentIcon, MenuItems, TaskStatus, useSave } from "./shared.tsx";
import { isWaiting } from "./status.ts";
import { useApp } from "./store.ts";
import { text } from "./text.ts";

export function counts(tasks: ReadonlyMap<string, Task>) {
  const grouped = batches(tasks);
  const waiting = waitingItems(tasks, grouped);
  let running = 0,
    queued = 0,
    done = 0;
  for (const t of tasks.values()) {
    if (t.delegate || t.sideOf || t.box !== "active") continue;
    if (t.state === "running") running++;
    if (t.state === "queued") queued++;
    if (t.state === "completed" && !isWaiting(t) && !(t.batchId && grouped.get(t.batchId)?.picking))
      done++;
  }
  return { waiting, running, queued, done };
}
type HeaderProps = {
  side: boolean;
  right: boolean;
  toggleSide: () => void;
  toggleRight: () => void;
  returnTask: () => void;
};
export function Header({ side, right, toggleSide, toggleRight, returnTask }: HeaderProps) {
  const { page } = useRoute();
  const { settings } = useSettings();
  const save = useSave();
  const [anchor, setAnchor] = useState<Anchor>();
  const { running, queued, waiting, done } = counts(useApp((s) => s.tasks));
  const simulated = useApp((s) => s.agents.has("test"));
  const outsideTabs = page === "auto" || page === "usage" || page === "pr" || page === "issues";
  const tab = page === "board" || page === "tools" || outsideTabs ? page : "task";
  const welcome = page === "welcome";
  const pending = usePending();
  const waitCount = waiting.length + pending.length;
  const waitLabel = text.waitingCount(waitCount);
  return (
    <header className="hd">
      <div>
        <b className="brand">{text.brand}</b>
        {simulated && (
          <span
            className="am"
            style={{
              background: "var(--amberbg)",
              fontSize: 12,
              fontWeight: 600,
              borderRadius: 6,
              padding: "2px 7px",
              whiteSpace: "nowrap",
            }}
          >
            模拟
          </span>
        )}
        {page === "board" ? (
          <Segmented
            label={text.columns}
            size="sm"
            value={settings.board.columns}
            options={[
              { value: 2, label: <Icon name="c2" size="s" />, title: text.two },
              { value: 3, label: <Icon name="c3" size="s" />, title: text.three },
            ]}
            onChange={(columns) => {
              if (columns !== settings.board.columns)
                void save({ board: { ...settings.board, columns } });
            }}
          />
        ) : (
          (page === "new" || page === "task" || page === "batch" || outsideTabs) && (
            <IconButton
              icon="side"
              label={side ? text.sideClose : text.sideOpen}
              onClick={toggleSide}
            />
          )
        )}
      </div>
      <div>
        {!welcome && (
          <nav className="seg">
            {(["task", "board", "tools"] as const).map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={tab === name}
                onClick={() => (name === "task" ? returnTask() : go({ page: name }))}
              >
                {text[name]}
              </button>
            ))}
          </nav>
        )}
      </div>
      <div className="rt">
        {!welcome &&
          (page === "board" ? (
            <>
              <span className="cnt">
                <b className="n bl">{running}</b>
                {text.running}
              </span>
              <span className="cnt">
                <b className="n am">{waitCount}</b>
                {text.waiting}
              </span>
              <span className="cnt">
                <b className="n">{queued}</b>
                {text.queue}
              </span>
              <span className="cnt">
                <b className="n gr">{done}</b>
                {text.done}
              </span>
            </>
          ) : (
            <>
              {waitCount > 0 && (
                <Button
                  size="sm"
                  className="oc-wait"
                  aria-expanded={!!anchor}
                  onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
                >
                  <Waiting />
                  {waitLabel}
                </Button>
              )}
              {page === "task" && (
                <IconButton
                  icon="sider"
                  label={right ? text.rightClose : text.rightOpen}
                  onClick={toggleRight}
                />
              )}
            </>
          ))}
      </div>
      {anchor && (
        <Popover
          anchor={anchor}
          label={waitLabel}
          width={330}
          align="end"
          onClose={() => setAnchor(undefined)}
        >
          <MenuItems label={waitLabel}>
            <FlowWaiting items={pending} close={() => setAnchor(undefined)} />
            {waiting.map((task) =>
              "members" in task ? (
                <BatchRow key={task.id} batch={task} close={() => setAnchor(undefined)} />
              ) : (
                <button
                  type="button"
                  key={task.taskId}
                  className="row"
                  onClick={() => {
                    setAnchor(undefined);
                    go({ page: "task", taskId: task.taskId });
                  }}
                >
                  <Avatar icon={agentIcon(task.agentId)} />
                  <span className="b el">{task.title || text.untitled}</span>
                  <span />
                  <TaskStatus task={task} />
                </button>
              ),
            )}
            {!waitCount && <div className="none">{waitLabel}</div>}
          </MenuItems>
        </Popover>
      )}
    </header>
  );
}
