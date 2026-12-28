import type { Task, Turn } from "@olivercode/contracts";
import { effectiveSettings } from "@olivercode/contracts";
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
import { text } from "../../app/text.ts";
import { isComposing } from "../../composer/model.ts";
import { Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { hasLayer } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { End, type EntryActions, EntryRow, type FinishActions, Progress } from "./Entries.tsx";
import { useFind } from "./find.ts";
import { Helpers } from "./Helpers/index.tsx";
import { type Anchor, useHistory, visibleAnchor } from "./history.ts";
import { FindText, QuotePage } from "./LongText.tsx";
import { relativeLabel } from "./path.ts";
import { SelectionBar } from "./SelectionBar.tsx";
import { t } from "./text.ts";
import { atBottom, locate, type Match, proposal, timeline } from "./timeline.ts";
import { useCitation } from "./useCitation.ts";
import { visibleResponses } from "./visibility.ts";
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
        if (selected || hits.size < 1500) (selected ? current : hits).add(r);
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
export function Conversation({ task, turn, panel, web, count, actions }: Props) {
  const { taskId } = task;
  const { settings } = useSettings();
  const route = useRoute();

  const keys = useKeys();
  const client = useClient();
  const [find, setFind] = useState<string | undefined>(
    route.page === "task" ? route.search : undefined,
  );
  const [index, setIndex] = useState(0);
  const open = find !== undefined;
  const history = useHistory(taskId);
  const { entries, turns, progress, page, load, saved, reset, destination } = history;
  const { sidebar } = settings;
  const targetQuote =
    route.page === "task" && route.citation?.taskId === taskId ? route.citation : undefined;
  const [dismissed, dismiss] = useState<typeof targetQuote>();
  const citation = targetQuote !== dismissed ? targetQuote : undefined;
  const [loadedQuote, setLoadedQuote] = useState<typeof citation>();
  const turnMode = effectiveSettings(settings, task.projectDir, taskId).responseMode === "turn";
  const revealAll = open || !!citation || !!task.waitingForCommand;
  const toolCalls =
    (open || citation) && settings.toolCalls !== "folded" ? "all" : settings.toolCalls;
  const rows = useMemo(() => {
    const rows = timeline(
      visibleResponses(entries, turns, turnMode, revealAll),
      turns,
      toolCalls,
      revealAll || !sidebar.rightOpen,
      task.workDir,
    );
    if (page?.newer && rows.at(-1)?.kind === "end") rows.pop();
    return rows;
  }, [
    entries,
    turns,
    toolCalls,
    sidebar.rightOpen,
    task.workDir,
    page?.newer,
    revealAll,
    turnMode,
  ]);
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
    getItemKey: (i) => rows[i]?.key ?? i,
    estimateSize: () => 70,
    overscan: 6,
    useFlushSync: false,
  });
  const prompts = useMemo(
    () =>
      rows.flatMap((row, i) => (row.kind === "message" && row.entry.role === "user" ? [i] : [])),
    [rows],
  );
  const { match, total, target } = useFind(
    client.engine,
    taskId,
    find,
    index,
    history.paged,
    rows,
    entries,
    task.updatedAt,
  );
  const { row: hit, occurrence } = match ?? {};
  const reveal = useEffectEvent((id: string) => void load("around", id));
  useEffect(() => {
    if (target) reveal(target);
  }, [target]);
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
  const goingLatest = useRef(false);
  const positioned = useRef<Anchor | undefined>(undefined);
  const remember = useCallback(() => {
    if (
      !initial.current ||
      open ||
      goingLatest.current ||
      (destination && positioned.current !== destination)
    )
      return;
    if (following.current && !page?.newer) {
      saved.delete(taskId);
      return;
    }
    const anchor = visibleAnchor(scroller.current, rows);
    if (anchor) saved.set(taskId, anchor);
  }, [open, page?.newer, rows, saved, taskId, destination]);
  const place = useCallback(
    (anchor: Anchor) => {
      const i = locate(rows, entries, anchor.id);
      if (i < 0) return false;
      following.current = false;
      const el = scroller.current;
      if (!el) return false;
      const row = el.querySelector<HTMLElement>(`[data-row="${i}"]`);
      if (!row) {
        const offset = virtual.getOffsetForIndex(i, "start");
        if (offset) el.scrollTop = offset[0];
        return false;
      }
      el.scrollTop +=
        row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
      lastTop.current = el.scrollTop;
      setAway(!!page?.newer || !atBottom(el));
      return true;
    },
    [entries, rows, page?.newer, virtual],
  );
  useLayoutEffect(() => {
    if (goingLatest.current && !history.detached) {
      goingLatest.current = false;
      bottom();
      return;
    }
    if (destination && positioned.current !== destination && place(destination)) {
      positioned.current = destination;
      remember();
    } else if (large && virtual.isScrolling && !history.busy.current) {
      // A large scroll can leave the old virtual range completely before the next render.
      remember();
    }
  });
  function latest() {
    if (citation) dismiss(citation);
    goingLatest.current = true;
    reset();
    if (!history.detached) {
      goingLatest.current = false;
      bottom();
    }
  }
  function extend(before: boolean) {
    const edge = entries.at(before ? 0 : -1);
    if (!edge || history.busy.current) return;
    following.current = false;
    void load(before ? "before" : "after", edge.entryId, visibleAnchor(scroller.current, rows));
  }

  useLayoutEffect(() => {
    if (initial.current || !rows.length) return;
    initial.current = true;
    const anchor = saved.get(taskId);
    if (citation) return;
    if (anchor && !open) {
      following.current = false;
      if (!place(anchor)) void load("around", anchor.id, anchor);
      return;
    }
    const prompt = prompts.at(-1);
    if (settings.openAtLastPrompt && prompt !== undefined && !open && !task.pending) {
      jump(prompt);
      if (scroller.current && atBottom(scroller.current)) following.current = true;
    } else bottom();
  }, [
    settings.openAtLastPrompt,
    citation,
    task.pending,
    jump,
    rows.length,
    prompts,
    open,
    bottom,
    place,
    load,
    saved,
    taskId,
  ]);
  useLayoutEffect(() => {
    if (!column.current || !scroller.current) return;
    const observer = new ResizeObserver(() => {
      if (open) return;
      if (following.current && !page?.newer) bottom();
      else if (scroller.current) {
        const anchor = saved.get(taskId);
        // TanStack already compensates when virtual rows are measured. Applying
        // the old viewport again here would undo large wheel or Page Up moves.
        if (anchor && !large) place(anchor);
        setAway(!!page?.newer || !atBottom(scroller.current));
      }
    });
    observer.observe(column.current);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [bottom, open, page?.newer, saved, taskId, place, large]);
  function previous(next = false) {
    if (citation) dismiss(citation);
    const anchor = visibleAnchor(scroller.current, rows);
    if (!anchor) return;
    const at = locate(rows, entries, anchor.id);
    const i = next ? prompts.find((i) => i > at) : prompts.findLast((i) => i < at);
    if (i !== undefined) {
      history.cancel();
      jump(i);
    } else if (next ? page?.newer : page?.older) void load(next ? "next" : "previous", anchor.id);
  }
  const showFind = useEffectEvent(() => {
    if (citation) dismiss(citation);
    if (!open)
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    following.current = false;
    setFind(find ?? "");
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  });
  function close() {
    history.cancel();
    const anchor = visibleAnchor(scroller.current, rows);
    if (anchor) saved.set(taskId, anchor);
    setFind(undefined);
    setIndex(0);
    if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    else scroller.current?.focus({ preventScroll: true });
  }
  useCitation(citation, rows, turns, !!citation && citation !== loadedQuote);
  const jumpToQuote = useEffectEvent(async (source: NonNullable<typeof citation>) => {
    following.current = false;
    setFind(undefined);
    const i = rows.findIndex((r) => r.key === source.entryId);
    if (i < 0) {
      if (!(await load("around", source.entryId))) return;
    } else {
      history.cancel();
      jump(i, "center");
    }
    setLoadedQuote(source);
  });
  useEffect(() => {
    if (!citation) return;
    void jumpToQuote(citation);
    // Keep the source open while selecting from it. The next action outside
    // the text restores the reader's normal display and folding preferences.
    const leave = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(".oc-say")) return;
      dismiss(citation);
    };
    document.addEventListener("click", leave, true);
    return () => document.removeEventListener("click", leave, true);
  }, [citation]);
  const jumpToEntry = useEffectEvent((entryId: string) => {
    const i = locate(rows, entries, entryId);
    if (i < 0) void load("around", entryId);
    else {
      history.cancel();
      jump(i, "center");
    }
  });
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
    const marked = view.querySelector("mark");
    if (marked) {
      marked.scrollIntoView({ block: "center" });
      return;
    }
    const selection = CSS.highlights?.get("findc")?.values().next().value;
    if (selection instanceof Range) {
      const rect = selection.getBoundingClientRect(),
        b = view.getBoundingClientRect();
      if (rect.height && (rect.top < b.top || rect.bottom > b.bottom))
        view.scrollTop += rect.top - b.top - view.clientHeight / 2;
    }
  }, [find, hit, occurrence]);
  function cycle(by: number) {
    if (total) setIndex((index + by + total) % total);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (isComposing(e) || hasLayer() || e.defaultPrevented || e.repeat) return;
      if (e.target instanceof Element && e.target.closest(".xterm")) return;
      if (keys.match(e, "find")) {
        e.preventDefault();
        showFind();
        return;
      }
      const editable =
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,select,[contenteditable]");
      if (!editable && (keys.match(e, "prevTurn") || keys.match(e, "nextTurn"))) {
        e.preventDefault();
        previous(keys.match(e, "nextTurn"));
        return;
      }
      if (!editable && keys.match(e, "lastTurn")) {
        e.preventDefault();
        latest();
        return;
      }
      if (e.key === "Escape" && open) {
        e.preventDefault();
        close();
      } else if (e.key === "Escape" && citation) {
        e.preventDefault();
        dismiss(citation);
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
    return (
      <FindText
        value={
          hit === i && find && occurrence !== undefined ? { term: find, occurrence } : undefined
        }
      >
        <QuotePage value={row.key === citation?.entryId ? (citation.chunk ?? 0) : undefined}>
          <EntryRow
            showActions={!beforeEnd}
            row={row}
            actions={actions}
            searching={open || (row.kind === "message" && row.key === citation?.entryId)}
          />
        </QuotePage>
      </FindText>
    );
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
              history.cancel();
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
            {find && `${total ? (index % total) + 1 : 0} / ${total}`}
          </span>
          <IconButton
            label={t.prev}
            icon="up"
            size="sm"
            onClick={() => cycle(-1)}
            disabled={!total}
          />
          <IconButton
            label={t.next}
            icon="cd"
            size="sm"
            onClick={() => cycle(1)}
            disabled={!total}
          />
          <IconButton label={t.close} icon="x" size="sm" onClick={close} />
        </div>
      )}
      <SelectionBar task={task} view={scroller} />
      <div className="oc-history-frame">
        {(prompts.length > 1 || page?.older || page?.newer) && (
          <div className="mm oc-jumps">
            <IconButton label={t.prompt} size="sm" icon="up" onClick={() => previous()} />
            {prompts.slice(-12).map((i) => (
              <button
                type="button"
                key={rows[i]?.key}
                title={rows[i]?.text.slice(0, 40)}
                aria-label={rows[i]?.text.slice(0, 40) || t.prompt}
                onClick={() => {
                  history.cancel();
                  jump(i);
                }}
              />
            ))}
            <IconButton label={t.nextPrompt} size="sm" icon="cd" onClick={() => previous(true)} />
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
            if (e.deltaY < 0) {
              following.current = false;
              if (page?.older && e.currentTarget.scrollTop < 48) extend(true);
            }
            if (e.deltaY > 0 && page?.newer && atBottom(e.currentTarget)) extend(false);
          }}
          onScroll={(e) => {
            const near = !page?.newer && atBottom(e.currentTarget);
            // A measured streaming row can grow between setting scrollTop and this event.
            const top = e.currentTarget.scrollTop;
            if (near && !open) following.current = true;
            else if (top < lastTop.current) following.current = false;
            if (!open && top < lastTop.current && top < 32 && page?.older) extend(true);
            lastTop.current = top;
            remember();
            setAway(!near && !following.current);
          }}
        >
          <div className="col" ref={column}>
            {history.failed && (
              <span className="rd t12" role="alert">
                {t.pageFailed}
              </span>
            )}
            {page?.older && (
              <button type="button" className="btn sm" onClick={() => extend(true)}>
                {t.older}
              </button>
            )}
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
            <Helpers task={task} inline />
            {page?.newer ? (
              <button type="button" className="btn sm" onClick={() => extend(false)}>
                {t.newer}
              </button>
            ) : progress ? (
              <Progress progress={progress} recording={task.recording} />
            ) : task.state === "running" &&
              !task.waitingForCommand &&
              (!writing || task.recording) ? (
              <div className="wait1">
                <Spinner />
                {task.recording
                  ? text.recording
                  : relativeLabel(task.workDir, task.progress?.label ?? t.working)}
              </div>
            ) : task.state === "stopped" && rows.length > 0 ? (
              <div className="wait1">
                <Icon name="stop" size="s" />
                {t.stopped}
              </div>
            ) : null}
          </div>
        </section>
        {(away || page?.newer) && (
          <button type="button" className="btn sm oc-bottom" onClick={latest}>
            <Icon name="cd" size="s" />
            {t.bottom}
          </button>
        )}
      </div>
    </>
  );
}
