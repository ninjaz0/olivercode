import type { Entry, Task, Turn } from "@olivercode/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useClient } from "../../app/client.tsx";
import { go, type Panel, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { isComposing, mockScene } from "../../composer/model.ts";
import { Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { hasLayer } from "../../kit/overlay.tsx";
import { End, type EntryActions, EntryRow, type FinishActions, Progress } from "./Entries.tsx";
import { relativeLabel } from "./path.ts";
import { SelectionBar } from "./SelectionBar.tsx";
import { t } from "./text.ts";
import { atBottom, locate, type Match, proposal, searchRows, timeline } from "./timeline.ts";
import "./conversation.css";

type Target = { entryId?: string; find?: boolean };
function paint(view: HTMLElement, query: string, match?: Match) {
  if (!CSS.highlights || !query) return;
  const hits = new Highlight(),
    current = new Highlight();
  const term = query.toLowerCase();
  for (const el of view.querySelectorAll<HTMLElement>("[data-row]")) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode(),
      occurrence = 0;
    while (node) {
      const text = (node.textContent ?? "").toLowerCase();
      for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length)) {
        const r = new Range();
        if (i + term.length > (node.textContent?.length ?? 0)) continue;
        r.setStart(node, i);
        r.setEnd(node, i + term.length);
        const selected = match?.row === Number(el.dataset.row) && match.occurrence === occurrence++;
        (selected ? current : hits).add(r);
      }
      node = walker.nextNode();
    }
  }
  CSS.highlights.set("find", hits);
  CSS.highlights.set("findc", current);
}
function clear() {
  CSS.highlights?.delete("find");
  CSS.highlights?.delete("findc");
}
type Props = {
  task: Task;
  turn?: Turn;
  panel?: Panel;
  count: number;
  web: boolean;
  actions: EntryActions & FinishActions;
};
const noEntries: Entry[] = [];
const noTurns: Turn[] = [];
function useRows(taskId: string, workDir: string) {
  const {
    settings: { toolCalls, sidebar },
  } = useSettings();
  const detail = useApp((s) => s.details.get(taskId));
  const entries = detail?.entries ?? noEntries;
  const turns = detail?.turns ?? noTurns;
  const rows = useMemo(
    () => timeline(entries, turns, toolCalls, !sidebar.rightOpen, workDir),
    [entries, turns, toolCalls, sidebar.rightOpen, workDir],
  );
  return { rows, entries, progress: detail?.progress };
}
export function Conversation({ task, turn, panel, web, count, actions }: Props) {
  const { taskId } = task;
  const { settings } = useSettings();
  const { rows, entries, progress } = useRows(taskId, task.workDir);
  const route = useRoute();

  const scene = mockScene(useClient());
  const [find, setFind] = useState<string | undefined>(
    scene === "find" && taskId === "done" ? t.findExample : undefined,
  );
  const [index, setIndex] = useState(0);
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const lastTop = useRef(0);
  const scroller = useRef<HTMLElement>(null),
    column = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement>(null);
  const large = rows.length > 80;
  const virtual = useVirtualizer({
    enabled: large,
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 70,
    overscan: 6,
    useFlushSync: false,
  });
  const prompts = useMemo(
    () =>
      rows.flatMap((row, i) => (row.kind === "message" && row.entry.role === "user" ? [i] : [])),
    [rows],
  );
  const matches = useMemo(() => (find ? searchRows(rows, find) : []), [find, rows]);
  const match = matches[index % matches.length];
  const { row: hit, occurrence } = match ?? {};
  const open = find !== undefined;
  const range = large ? virtual.getVirtualItems() : undefined;
  const height = large ? virtual.getTotalSize() : undefined;

  const bottom = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    setAway(false);
  }, []);
  const jump = useCallback(
    (i: number, align: "start" | "center" = "start") => {
      const el = scroller.current;
      if (!el || i < 0) return;
      following.current = false;
      if (large) virtual.scrollToIndex(i, { align });
      else {
        const child = el.querySelector<HTMLElement>(`[data-row="${i}"]`);
        if (child)
          el.scrollTop +=
            child.getBoundingClientRect().top -
            el.getBoundingClientRect().top -
            (align === "center" ? Math.max(0, (el.clientHeight - child.offsetHeight) / 2) : 16);
      }
      setAway(!atBottom(el));
    },
    [large, virtual],
  );
  const initial = useRef(false);
  useLayoutEffect(() => {
    if (initial.current || !rows.length) return;
    initial.current = true;
    const prompt = prompts.at(-1);
    if (settings.openAtLastPrompt && prompt !== undefined && !open && !task.pending) {
      jump(prompt);
      if (scroller.current && atBottom(scroller.current)) following.current = true;
    } else bottom();
  }, [settings.openAtLastPrompt, task.pending, jump, rows.length, prompts, open, bottom]);
  useLayoutEffect(() => {
    if (!column.current || !scroller.current) return;
    const observer = new ResizeObserver(() => {
      if (following.current) bottom();
      else if (scroller.current) {
        following.current = atBottom(scroller.current);
        setAway(!following.current);
      }
    });
    observer.observe(column.current);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [bottom]);
  function previous() {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const first = Array.from(el.querySelectorAll<HTMLElement>("[data-row]")).find(
      (row) => row.getBoundingClientRect().bottom > top + 20,
    );
    const at = Number(first?.dataset.row ?? rows.length);
    jump(prompts.findLast((i) => i < at) ?? prompts[0] ?? 0);
  }
  const showFind = useEffectEvent(() => {
    if (!open)
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFind(find ?? "");
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  });
  function close() {
    setFind(undefined);
    setIndex(0);
    if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    else scroller.current?.focus({ preventScroll: true });
  }
  const jumpToEntry = useEffectEvent((entryId: string) =>
    jump(locate(rows, entries, entryId), "center"),
  );
  useEffect(() => {
    if (route.page !== "task") return;
    const target = route as Target;
    if (target.find) showFind();
    if (target.entryId) jumpToEntry(target.entryId);
  }, [route]);
  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useLayoutEffect(() => {
    if (hit !== undefined) jump(hit, "center");
  }, [hit, jump]);
  useLayoutEffect(() => {
    const el = column.current;
    if (!el || !find) return;
    paint(el, find, match);
    return clear;
  });
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view || !find || hit === undefined || occurrence === undefined) return;
    const selection = CSS.highlights?.get("findc")?.values().next().value;
    if (selection instanceof Range) {
      const rect = selection.getBoundingClientRect(),
        b = view.getBoundingClientRect();
      if (rect.height && (rect.top < b.top || rect.bottom > b.bottom))
        view.scrollTop += rect.top - b.top - view.clientHeight / 2;
    }
  }, [find, hit, occurrence]);
  function cycle(by: number) {
    if (matches.length) setIndex((index + by + matches.length) % matches.length);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (isComposing(e) || hasLayer() || e.defaultPrevented || e.repeat) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        showFind();
      }
      if (e.key === "Escape" && open) {
        e.preventDefault();
        close();
      } else if (
        e.key === "Escape" &&
        panel &&
        !(e.target instanceof HTMLElement && e.target.closest("input,textarea,select,.xterm"))
      ) {
        e.preventDefault();
        go({ page: "task", taskId });
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function render(i: number) {
    const row = rows[i];
    if (!row) return null;
    if (row.kind === "end" && turn && turn.turnId === row.turnId) {
      if (proposal(task, entries)) return null;
      const previous = rows[i - 1];
      const answer =
        previous?.kind === "message" &&
        previous.entry.role === "assistant" &&
        previous.turnId === row.turnId
          ? previous
          : undefined;
      return <End {...{ task, turn, panel, count, web, actions, answer }} />;
    }
    const beforeEnd =
      rows[i + 1]?.kind === "end" && row.turnId === turn?.turnId && !proposal(task, entries);
    return <EntryRow showActions={!beforeEnd} row={row} actions={actions} searching={!!find} />;
  }
  const writing = rows.at(-1)?.kind === "writing";
  return (
    <>
      {open && (
        <div className="tl oc-find">
          <Icon name="search" size="s" />
          <input
            className="bare"
            ref={input}
            placeholder={t.search}
            aria-label={t.search}
            value={find}
            onChange={(e) => {
              setFind(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                cycle(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="k3 n t12" aria-live="polite">
            {find && `${matches.length ? (index % matches.length) + 1 : 0} / ${matches.length}`}
          </span>
          <IconButton
            label={t.prev}
            icon="up"
            size="sm"
            onClick={() => cycle(-1)}
            disabled={!matches.length}
          />
          <IconButton
            label={t.next}
            icon="cd"
            size="sm"
            onClick={() => cycle(1)}
            disabled={!matches.length}
          />
          <IconButton label={t.close} icon="x" size="sm" onClick={close} />
        </div>
      )}
      <SelectionBar task={task} view={scroller} />
      <div className="oc-history-frame">
        {prompts.length > 1 && (
          <div className="mm oc-jumps">
            <IconButton label={t.prompt} size="sm" icon="up" onClick={previous} />
            {prompts.slice(-12).map((i) => (
              <button
                type="button"
                key={rows[i]?.key}
                title={rows[i]?.text.slice(0, 40)}
                aria-label={rows[i]?.text.slice(0, 40) || t.prompt}
                onClick={() => jump(i)}
              />
            ))}
          </div>
        )}
        <section
          className="scr oc-scroll"
          ref={scroller}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Allow Page Up and Down in a scroll area containing buttons.
          tabIndex={0}
          aria-label={t.focusText}
          onClickCapture={(e) => {
            if (e.target instanceof Element && e.target.closest('.op[aria-expanded="false"]'))
              following.current = false;
          }}
          onWheel={(e) => {
            if (e.deltaY < 0) following.current = false;
          }}
          onScroll={(e) => {
            const near = atBottom(e.currentTarget);
            // A measured streaming row can grow between setting scrollTop and this event.
            const top = e.currentTarget.scrollTop;
            if (near) following.current = true;
            else if (top < lastTop.current) following.current = false;
            lastTop.current = top;
            setAway(!near && !following.current);
          }}
        >
          <div className="col" ref={column}>
            {!rows.length && !progress && task.state !== "running" && <Empty>{t.empty}</Empty>}
            {range ? (
              <div className="oc-window" style={{ height }}>
                {range.map((v) => (
                  <div
                    data-index={v.index}
                    data-row={v.index}
                    key={rows[v.index]?.key}
                    ref={virtual.measureElement}
                    className="oc-entry oc-virtual"
                    style={{ transform: `translateY(${v.start}px)` }}
                  >
                    {render(v.index)}
                  </div>
                ))}
              </div>
            ) : (
              rows.map((r, i) => (
                <div className="oc-entry" key={r.key} data-row={i}>
                  {render(i)}
                </div>
              ))
            )}
            {progress ? (
              <Progress progress={progress} />
            ) : task.state === "running" && !writing ? (
              <div className="wait1">
                <Spinner />
                {relativeLabel(task.workDir, task.progress?.label ?? t.working)}
              </div>
            ) : task.state === "stopped" && rows.length > 0 ? (
              <div className="wait1">
                <Icon name="stop" size="s" />
                {t.stopped}
              </div>
            ) : null}
          </div>
        </section>
        {away && (
          <button type="button" className="btn sm oc-bottom" onClick={bottom}>
            <Icon name="cd" size="s" />
            {t.bottom}
          </button>
        )}
      </div>
    </>
  );
}
