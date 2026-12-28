import type { Task } from "@olivercode/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, Empty, Icon, IconButton, Segmented, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, hasLayer, Popover } from "../kit/overlay.tsx";
import { useConnected } from "../pages/issues/shared.tsx";
import { TaskLink, useLinks } from "../pages/pr/shared.tsx";
import { t as pr } from "../pages/pr/text.ts";
import { direction } from "../pages/task/direction.ts";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { relativeLabel } from "../pages/task/path.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { BatchRow } from "./BatchRow.tsx";
import { folders, itemKey, pathKey, selectRange, taskList, toggle } from "./list.ts";
import { type Bindings, useOrdering } from "./Ordering.tsx";
import { go, useRoute } from "./route.ts";
import { useSettings } from "./settings.tsx";
import {
  Avatar,
  agentIcon,
  agentName,
  composing,
  MenuItems,
  TaskStatus,
  TaskTime,
  useSave,
} from "./shared.tsx";
import { useApp } from "./store.ts";
import { type OfferUndo, type SaveTool, useTaskMenu } from "./TaskMenu.tsx";
import { text } from "./text.ts";

type RowEvent = MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>;
type RowAction = (
  id: string,
  event: RowEvent,
  action: "open" | "keys" | "context" | "settle" | "later",
) => void;
const TaskRow = memo(function TaskRow({
  task,
  current,
  selecting,
  selected,
  busy,
  handle,
  tab,
  ordering,
}: {
  task: Task;
  current: boolean;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  handle: RefObject<RowAction>;
  tab: boolean;
  ordering?: Bindings;
}) {
  const { taskId: id } = task;
  return (
    <>
      <button
        type="button"
        className={cx("row", current && "on", selected && "pick")}
        aria-current={current ? "page" : undefined}
        aria-pressed={selecting ? selected : undefined}
        tabIndex={tab ? 0 : -1}
        data-task={id}
        {...ordering}
        title={ordering?.title ?? task.pending ?? task.progress?.label}
        onClick={(e) => handle.current(id, e, "open")}
        onKeyDown={(e) => {
          ordering?.onKeyDown(e);
          if (!e.defaultPrevented) handle.current(id, e, "keys");
        }}
        onContextMenu={(e) => handle.current(id, e, "context")}
      >
        {selecting ? (
          <span className="av">
            <span className={cx("cb", selected && "y")}>
              <Icon name="check" />
            </span>
          </span>
        ) : (
          <Avatar icon={agentIcon(task.agentId)} label={agentName(task.agentId)} />
        )}
        <span
          className={cx("el", (task.unread || task.state !== "completed") && "b")}
          title={task.title}
          dir={direction(task.title)}
        >
          <span className="pr-side-title">
            <span className="el">{relativeLabel(task.workDir, task.title || text.untitled)}</span>
            <TaskLink id={id} small />
          </span>
        </span>
        <TaskTime task={task} />
        <TaskStatus task={task} />
      </button>
      {!selecting && task.box === "active" && (
        <span className="oc-hover">
          <IconButton
            icon="clock"
            size="sm"
            label={text.remind}
            disabled={busy}
            tabIndex={-1}
            onClick={(e) => handle.current(id, e, "later")}
          />
          <IconButton
            icon="check"
            size="sm"
            label={text.settle}
            disabled={busy}
            tabIndex={-1}
            onClick={(e) => handle.current(id, e, "settle")}
          />
        </span>
      )}
    </>
  );
});

interface SidebarProps {
  search: () => void;
  offerUndo: OfferUndo;
  mac: boolean;
  onSaveTool?: SaveTool;
}
export function Sidebar({ search, offerUndo, mac, onSaveTool }: SidebarProps) {
  const keys = useKeys();
  const route = useRoute();
  const pulls = useLinks().length > 0;
  const trackers = useConnected();
  const { settings } = useSettings();
  const save = useSave();
  const { sidebar } = settings;
  const tasks = useApp((s) => s.tasks);
  const groups = useApp((s) => s.groups);
  const projects = useApp((s) => s.projects);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [filter, setFilter] = useState<Anchor>();
  const [selection, setSelection] = useState(new Set<string>());
  const [focus, setFocus] = useState<string>();
  const anchor = useRef<string>(undefined);
  const area = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () =>
      taskList({ tasks, projects, groups }, sidebar, settings.folderOrder === "manual", expanded),
    [tasks, groups, projects, sidebar, settings.folderOrder, expanded],
  );
  const order = useOrdering(rows, selection, setSelection);
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((r, i) => {
      if ("taskId" in r) map.set(r.taskId, i);
    });
    return map;
  }, [rows]);
  const selected = [...selection].filter((id) => positions.has(id));
  const selecting = selected.length > 0;
  const current = route.page === "task" ? route.taskId : undefined;
  const actions = useTaskMenu({
    mac,
    onSaveTool,
    offerUndo,
    onFinished: (ids) => setSelection(new Set(ids)),
  });
  const { busy } = actions;
  useEffect(() => {
    if (!current || busy || !keys.map.settle) return;
    function settle(event: globalThis.KeyboardEvent) {
      if (
        !current ||
        hasLayer() ||
        event.defaultPrevented ||
        !keys.match(event, "settle") ||
        (event.target instanceof Element && event.target.closest(".xterm"))
      )
        return;
      event.preventDefault();
      actions.move([current], { box: "settled" });
    }
    window.addEventListener("keydown", settle);
    return () => window.removeEventListener("keydown", settle);
  });
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => area.current,
    getItemKey: (i) => itemKey(rows[i] as (typeof rows)[number]),
    estimateSize: (i) =>
      rows[i] && ("taskId" in rows[i] || rows[i].batch)
        ? settings.textSize === "large"
          ? 59
          : 56
        : settings.textSize === "large"
          ? 35
          : 32,
    overscan: 3,
  });
  const measured = useRef(settings.textSize);
  useLayoutEffect(() => {
    if (measured.current !== settings.textSize) list.measure();
    measured.current = settings.textSize;
  }, [list, settings.textSize]);
  // Also reveal tasks opened from the waiting menu, search or a notification.
  const revealed = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!current) {
      revealed.current = undefined;
      return;
    }
    if (revealed.current === current) return;
    const index = positions.get(current);
    if (index === undefined) return;
    revealed.current = current;
    list.scrollToIndex(index, { align: "auto" });
  }, [current, positions, list]);
  const visible = list.getVirtualItems();
  const tabbable =
    visible.find((v) => v.index === positions.get(focus ?? current ?? "")) ??
    visible.find((v) => {
      const r = rows[v.index];
      return r && "taskId" in r && v.end > (list.scrollOffset ?? 0);
    });
  useEffect(() => {
    if (!selecting) return;
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !hasLayer() && !composing(e) && !e.defaultPrevented) {
        e.preventDefault();
        setSelection(new Set());
      }
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [selecting]);
  function focusRow(id: string) {
    const i = positions.get(id);
    if (i === undefined) return;
    setFocus(id);
    list.scrollToIndex(i, { align: "auto" });
    const find = () =>
      area.current?.querySelector<HTMLButtonElement>(`button[data-task="${CSS.escape(id)}"]`);
    const button = find();
    if (button) button.focus({ preventScroll: true });
    else requestAnimationFrame(() => find()?.focus({ preventScroll: true }));
  }
  function range(id: string, from: string, add: boolean) {
    const ids = selectRange([...positions.keys()], from, id);
    setSelection(new Set(add ? [...selected, ...ids] : ids));
  }
  function rowAction(id: string, e: RowEvent, action: Parameters<RowAction>[2]) {
    const mod = e.ctrlKey || e.metaKey;
    const at = anchorOf(e.currentTarget);
    if (action === "context") {
      e.preventDefault();
      e.currentTarget.focus();
      const point =
        "clientX" in e && (e.clientX || e.clientY)
          ? { left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY }
          : at;
      if (selecting && selection.has(id)) actions.open("bulk", selected, point);
      else actions.open("context", [id], point);
      return;
    }
    if (busy) return;
    if (action === "later") {
      actions.open("later", [id], at);
      return;
    }
    if (action === "settle") {
      actions.move([id], { box: "settled" });
      return;
    }
    if (action === "open") {
      setFocus(id);
      if (e.shiftKey) {
        const from = anchor.current ?? current ?? id;
        anchor.current = from;
        range(id, from, mod);
      } else {
        anchor.current = id;
        if (mod || selecting) setSelection(toggle(new Set(selected), id));
        else go({ page: "task", taskId: id });
      }
      return;
    }
    if (!("key" in e) || composing(e.nativeEvent)) return;
    const ids = [...positions.keys()];
    const index = ids.indexOf(id);
    if (mod && e.key.toLowerCase() === "a") setSelection(new Set(ids));
    else if (e.key === " ") {
      anchor.current = id;
      setSelection(toggle(new Set(selected), id));
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))
      rowAction(id, e, "context");
    else if (keys.match(e.nativeEvent, "remove"))
      actions.open("delete", selecting ? selected : [id], at, keys.map.remove !== keys.base.remove);
    else if (keys.match(e.nativeEvent, "rename") && !selecting) actions.open("rename", [id], at);
    else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
      const next =
        ids[
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? ids.length - 1
              : index + (e.key === "ArrowUp" ? -1 : 1)
        ];
      if (next) {
        if (e.shiftKey) {
          anchor.current ??= id;
          range(next, anchor.current, mod);
        } else anchor.current = next;
        focusRow(next);
      }
    } else return;
    e.preventDefault();
  }
  // A live handler with stable identity keeps unrelated rows memoized during streaming.
  const handle = useRef<RowAction>(rowAction);
  useLayoutEffect(() => {
    handle.current = rowAction;
  });
  const hidden = new Set(sidebar.hiddenFolders.map(pathKey));
  const dirs = filter ? folders({ tasks, projects }) : [];
  return (
    <aside className="side pn oc-side" aria-label={text.task}>
      <div className="st1">
        <Button
          kind="primary"
          onClick={() => {
            setSelection(new Set());
            go({ page: "new" });
          }}
        >
          <Icon name="plus" size="s" />
          {text.newTask}
        </Button>
        <IconButton icon="search" label={text.search} onClick={search} />
      </div>
      <nav className="tiles oc-tiles" aria-label={text.pages}>
        {(
          [
            { page: "auto", icon: "flow" },
            { page: "usage", icon: "chart" },
          ] as const
        ).map(({ page, icon }) => (
          <button
            type="button"
            key={page}
            className={cx(route.page === page && "on")}
            aria-current={route.page === page ? "page" : undefined}
            onClick={() => go({ page })}
          >
            <Icon name={icon} />
            {text[page]}
          </button>
        ))}
        {(route.page === "pr" || pulls) && (
          <button
            type="button"
            className={cx("pr-tile", route.page === "pr" && "on")}
            aria-current={route.page === "pr" ? "page" : undefined}
            onClick={() => go({ page: "pr" })}
          >
            <Icon name="merge" />
            {pr.title}
          </button>
        )}
        {(route.page === "issues" || trackers) && (
          <button
            type="button"
            className={cx(route.page === "issues" && "on")}
            aria-current={route.page === "issues" ? "page" : undefined}
            onClick={() => go({ page: "issues" })}
          >
            <Icon name="issue" />
            {text.issues}
          </button>
        )}
      </nav>
      <div className="lst" ref={area}>
        {!rows.length && <Empty>{hidden.size ? text.noVisible : text.noTask}</Empty>}
        <div className="oc-items" style={{ height: list.getTotalSize() }}>
          {visible.map((v) => {
            const row = rows[v.index];
            if (!row) return null;
            const title = !("taskId" in row) && (
              <>
                {row.fold && (
                  <span className="ar">
                    <Icon name="cr" size="xs" />
                  </span>
                )}
                {row.icon && <Icon name={row.icon} size="s" />}
                <span className="el" title={row.path ?? row.title}>
                  {row.title}
                </span>
                <span className="sp" />
                <span className="n">{row.length}</span>
              </>
            );
            const fold = "fold" in row ? row.fold : undefined;
            return (
              <div
                className="oc-item"
                key={v.key}
                style={{ height: v.size, transform: `translateY(${v.start}px)` }}
              >
                {"taskId" in row ? (
                  <TaskRow
                    task={row}
                    ordering={sidebar.group === "group" ? order.bindings(row) : undefined}
                    current={row.taskId === current}
                    selecting={selecting}
                    selected={selection.has(row.taskId)}
                    busy={busy}
                    handle={handle}
                    tab={v.index === tabbable?.index}
                  />
                ) : row.batch ? (
                  <BatchRow
                    batch={row.batch}
                    expanded={expanded.has(row.key)}
                    expand={() => {
                      setExpanded(toggle(expanded, row.key));
                      setSelection(new Set());
                    }}
                  />
                ) : fold ? (
                  <button
                    type="button"
                    className="gh"
                    aria-expanded={expanded.has(fold)}
                    onClick={() => {
                      setExpanded(toggle(expanded, fold));
                      setSelection(new Set());
                    }}
                  >
                    {title}
                  </button>
                ) : row.groupId !== undefined ? (
                  <button
                    type="button"
                    className="gh"
                    {...order.bindings(row)}
                    onClick={order.hint}
                  >
                    {title}
                  </button>
                ) : (
                  <div className="gh">{title}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {selecting ? (
        <div className="f oc-foot oc-bulk">
          <b className="n">{text.selected(selected.length)}</b>
          <span className="sp" />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => actions.move(selected, { box: "settled" })}
          >
            {text.settle}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => actions.move(selected, { box: "archived" })}
          >
            {text.archive}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={(e) => actions.open("bulk", selected, anchorOf(e.currentTarget))}
          >
            {busy ? <Spinner /> : text.more}
          </Button>
          <IconButton
            size="sm"
            icon="x"
            label={text.cancel}
            onClick={() => setSelection(new Set())}
          />
        </div>
      ) : (
        <div className="f oc-foot">
          <Segmented
            size="sm"
            label={text.sort}
            value={sidebar.group}
            options={[
              { value: "progress", label: text.progress },
              { value: "folder", label: text.folder },
              { value: "group", label: text.group },
            ]}
            onChange={(group) => {
              list.scrollToOffset(0);
              void save({ sidebar: { ...sidebar, group } });
            }}
          />
          <span className="sp" />
          <IconButton
            size="sm"
            icon="filter"
            label={text.filter}
            aria-pressed={!!hidden.size}
            onClick={(e) => setFilter(anchorOf(e.currentTarget))}
          />
          <IconButton
            size="sm"
            icon="gear"
            label={text.settings}
            onClick={() => go({ page: "settings" })}
          />
        </div>
      )}
      {filter && (
        <Popover
          label={text.filter}
          width={250}
          anchor={filter}
          onClose={() => setFilter(undefined)}
        >
          <MenuItems label={text.filter}>
            <div className="lab">{text.folder}</div>
            {hidden.size > 0 && (
              <button
                type="button"
                className="mi bl"
                onClick={() => void save({ sidebar: { ...sidebar, hiddenFolders: [] } })}
              >
                {text.showAll}
              </button>
            )}
            {dirs.map(({ path }) => {
              const key = pathKey(path);
              return (
                <button
                  type="button"
                  className="mi"
                  key={key}
                  title={path}
                  aria-pressed={!hidden.has(key)}
                  onClick={() =>
                    void save({
                      sidebar: {
                        ...sidebar,
                        hiddenFolders: hidden.has(key)
                          ? sidebar.hiddenFolders.filter((f) => pathKey(f) !== key)
                          : [...sidebar.hiddenFolders, path],
                      },
                    })
                  }
                >
                  <span className={cx("cb", !hidden.has(key) && "y")}>
                    <Icon name="check" />
                  </span>
                  <PathLabel path={path} />
                </button>
              );
            })}
            {!dirs.length && <Empty>{text.noTask}</Empty>}
          </MenuItems>
        </Popover>
      )}
      {order.dialog}
      {actions.layer}
    </aside>
  );
}
