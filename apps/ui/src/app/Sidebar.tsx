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
import { BoardLink } from "../computers/Board.tsx";
import { Button, Empty, Icon, IconButton, Segmented, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, hasLayer, Popover } from "../kit/overlay.tsx";
import { useConnected } from "../pages/issues/shared.tsx";
import { TaskLink, useLinks } from "../pages/pr/shared.tsx";
import { t as pr } from "../pages/pr/text.ts";
import { direction } from "../pages/task/direction.ts";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { relativeLabel } from "../pages/task/path.ts";
import { BalanceTile } from "../pages/usage/Balances.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { BatchRow } from "./BatchRow.tsx";
import { folders, itemKey, pathKey, selectRange, taskList, toggle } from "./list.ts";
import { type Bindings, useOrdering } from "./Ordering.tsx";
import { useRows } from "./organize/gestures.ts";
import { clear, defaults } from "./organize/model.ts";
import { Preferences } from "./organize/Preferences.tsx";
import { Row } from "./organize/Row.tsx";
import { useRoots, useSections } from "./organize/Sections.tsx";
import { o } from "./organize/text.ts";
import { applyView, setFilter as setScope, useFilter } from "./organize/views.ts";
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
  const {
    settings: { organizer: prefs, sidebar },
  } = useSettings();
  const compact = sidebar.group === "folder" && prefs?.multiline === false;
  const fields = prefs?.row ?? prefs?.suggestedRow;
  const custom = compact || !!fields;
  return (
    <>
      <button
        type="button"
        className={cx("row", custom && "oc-custom", current && "on", selected && "pick")}
        aria-label={custom ? task.title : undefined}
        aria-current={current ? "page" : undefined}
        aria-pressed={selecting ? selected : undefined}
        tabIndex={tab ? 0 : -1}
        data-task={id}
        {...ordering}
        title={ordering?.title ?? task.pending ?? task.progress?.label}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            go({ page: "task", taskId: id });
          }
        }}
        onClick={(e) =>
          e.altKey ? go({ page: "task", taskId: id }) : handle.current(id, e, "open")
        }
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
          !custom && <Avatar icon={agentIcon(task.agentId)} label={agentName(task.agentId)} />
        )}
        {custom ? (
          <Row task={task} fields={fields} compact={compact} />
        ) : (
          <>
            <span
              className={cx("el", (task.unread || task.state !== "completed") && "b")}
              title={task.title}
              dir={direction(task.title)}
            >
              <span className="pr-side-title">
                <span className="el">
                  {task.transfer && (task.transfer.targetId ? "已搬走 · " : "核对交接 · ")}
                  {relativeLabel(task.workDir, task.title || text.untitled)}
                </span>
                <TaskLink id={id} small />
              </span>
            </span>
            <TaskTime task={task} />
            <TaskStatus task={task} />
          </>
        )}
      </button>
      {!selecting && (task.box === "snoozed" || task.box === "settled") && (
        <span className="oc-hover">
          <IconButton
            icon="undo"
            data-sweep={id}
            size="sm"
            label={text.restore}
            disabled={busy}
            tabIndex={-1}
            onClick={(e) => handle.current(id, e, "settle")}
          />
        </span>
      )}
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
            data-sweep={id}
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
  const current = route.page === "task" ? route.taskId : undefined;
  const [limit, expand] = useState(40);
  const prefs = settings.organizer ?? defaults;
  const [preferences, customize] = useState<"row" | "view">();
  const scope = useFilter();
  const compact = sidebar.group === "folder" && !prefs.multiline;
  const filtered = !!(scope.search || scope.unread);
  const roots = useRoots(sidebar.group === "folder", prefs);
  const rows = useMemo(
    () =>
      taskList({ tasks, projects, groups }, sidebar, settings.folderOrder === "manual", expanded, {
        prefs,
        filter: scope,
        current,
        limit,
        roots,
      }),
    [
      tasks,
      groups,
      projects,
      sidebar,
      settings.folderOrder,
      expanded,
      prefs,
      scope,
      current,
      limit,
      roots,
    ],
  );
  const order = useOrdering(rows, selection, setSelection, offerUndo);
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((r, i) => {
      if ("taskId" in r) map.set(r.taskId, i);
    });
    return map;
  }, [rows]);
  const selected = [...selection].filter((id) => positions.has(id));
  const selecting = selected.length > 0;
  const actions = useTaskMenu({
    mac,
    onSaveTool,
    nudge: order.nudge,
    offerUndo,
    onFinished: (ids) => setSelection(new Set(ids)),
  });
  const { busy } = actions;
  const sweep = useRows(positions, actions, offerUndo);
  const sections = useSections(rows, actions, order, offerUndo);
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
        ? compact && "taskId" in rows[i]
          ? 38
          : settings.textSize === "large"
            ? 59
            : 56
        : settings.textSize === "large"
          ? 35
          : 32,
    overscan: 3,
  });
  const heightKey = settings.textSize + String(compact);
  const measured = useRef(heightKey);
  useLayoutEffect(() => {
    if (measured.current !== heightKey) list.measure();
    measured.current = heightKey;
  }, [list, heightKey]);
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
      actions.move([id], { box: tasks.get(id)?.box === "active" ? "settled" : "active" });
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
      <nav className={cx("tiles oc-tiles", !!prefs.entries && "oc-chosen")} aria-label={text.pages}>
        {(
          prefs.entries ??
          (["auto", "usage", "pr", "issues"] as const).filter(
            (page) =>
              (page !== "pr" || route.page === "pr" || pulls) &&
              (page !== "issues" || route.page === "issues" || trackers),
          )
        ).map((page) => (
          <button
            type="button"
            key={page}
            className={cx(page === "pr" && "pr-tile", route.page === page && "on")}
            aria-current={route.page === page ? "page" : undefined}
            onClick={() => go({ page })}
          >
            <Icon
              name={
                (
                  {
                    auto: "flow",
                    usage: "chart",
                    pr: "merge",
                    issues: "issue",
                    board: "c2",
                    tools: "cube",
                  } as const
                )[page]
              }
            />
            {page === "pr" ? pr.title : text[page]}
          </button>
        ))}
      </nav>
      <BalanceTile />
      <BoardLink />
      {filtered && (
        <Button
          size="sm"
          className="oc-filtered"
          aria-label={o.clear}
          onClick={() => setScope(clear)}
        >
          <span className="el">
            {[scope.search, scope.unread && o.unread].filter(Boolean).join(" · ")}
          </span>
          <Icon name="x" size="s" />
        </Button>
      )}
      <div className="lst" ref={area} {...sweep.handlers}>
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
                data-sweep-active={"taskId" in row && sweep.range.has(row.taskId) ? "" : undefined}
                key={v.key}
                style={{ height: v.size, transform: `translateY(${v.start}px)` }}
              >
                {"taskId" in row ? (
                  <TaskRow
                    task={row}
                    ordering={
                      sidebar.group === "group" && prefs.sort === "default"
                        ? order.bindings(row)
                        : sidebar.group === "folder"
                          ? sections.projectDrag(row)
                          : undefined
                    }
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
                ) : row.load ? (
                  <button type="button" className="gh bl" onClick={() => expand((n) => n + 40)}>
                    {o.more} · {row.length}
                  </button>
                ) : row.groupId !== undefined || row.path ? (
                  sections.render(row)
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
            aria-pressed={!!hidden.size || filtered}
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
      {preferences && <Preferences initialTab={preferences} close={() => customize(undefined)} />}
      {filter && (
        <Popover
          label={text.filter}
          width={250}
          anchor={filter}
          onClose={() => setFilter(undefined)}
        >
          <MenuItems label={text.filter}>
            {(["view", "row"] as const).map((tab) => (
              <button
                type="button"
                className="mi"
                key={tab}
                onClick={() => {
                  setFilter(undefined);
                  customize(tab);
                }}
              >
                {tab === "view" ? o.view : o.customize}
              </button>
            ))}
            {prefs.views.slice(0, 4).map((v) => (
              <button
                type="button"
                key={v.id}
                className="mi el"
                onClick={async () => {
                  if (await save(applyView(settings, v))) {
                    setScope(v);
                    setFilter(undefined);
                  }
                }}
              >
                {v.name}
              </button>
            ))}
            <div className="sep" />
            {sidebar.group === "folder" &&
              [...tasks.values()].some((t) => t.box === "archived") && (
                <button
                  type="button"
                  className="mi"
                  aria-pressed={expanded.has("archived")}
                  onClick={() => {
                    setExpanded(toggle(expanded, "archived"));
                    setFilter(undefined);
                  }}
                >
                  {o.archived}
                </button>
              )}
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
      {sections.layer}
      {order.dialog}
      {actions.layer}
    </aside>
  );
}
