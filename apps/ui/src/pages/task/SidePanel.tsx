import type { Task } from "@olivercode/contracts";
import { effectiveSettings } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useClient } from "../../app/client.tsx";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { isBusy } from "../../app/status.ts";
import { useApp, useStore } from "../../app/store.ts";
import { useAction } from "../../composer/actions.ts";
import { tooLong } from "../../composer/limits.ts";
import { isComposing, issue, once } from "../../composer/model.ts";
import { draftWarning, lostImage, words } from "../../composer/text.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { hasLayer, useToast } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { SideBranch } from "./Branches.tsx";
import { CopyAnswer } from "./CopyAnswer.tsx";
import { copySelection } from "./clipboard.ts";
import { direction } from "./direction.ts";
import { QuotePage } from "./LongText.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { QuotePart } from "./QuotePart.tsx";
import { closeSide, quote, sideThread } from "./side.ts";
import { t } from "./text.ts";
import { timeline } from "./timeline.ts";
import { useCitation } from "./useCitation.ts";
import { visibleResponses } from "./visibility.ts";

function Discussion({ side, parent }: { side: Task; parent: string }) {
  const store = useStore();
  const client = useClient();
  const { taskId } = side;
  const detail = useApp((s) => s.details.get(taskId));
  const failed = useApp((s) => s.detailErrors?.has(taskId));
  const { settings } = useSettings();
  const turnMode = effectiveSettings(settings, side.projectDir, taskId).responseMode === "turn";
  const messages = useMemo(
    () =>
      detail
        ? timeline(
            visibleResponses(detail.entries, detail.turns, turnMode, false),
            detail.turns,
            "result",
          ).filter((r) => r.kind === "message")
        : [],
    [detail, turnMode],
  );
  const view = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (!failed && !detail) void store.open(taskId).catch(() => {});
  }, [store, taskId, failed, detail]);
  useLayoutEffect(() => {
    if (view.current && following.current && messages.length)
      view.current.scrollTop = view.current.scrollHeight;
  }, [messages]);
  const route = useRoute();
  const citation =
    route.page === "task" && route.citation?.taskId === taskId ? route.citation : undefined;
  useCitation(citation, messages, detail?.turns ?? [], !detail);
  if (failed)
    return (
      <Empty>
        {t.unavailable}{" "}
        <Button size="sm" onClick={() => void store.open(taskId).catch(() => {})}>
          {t.retry}
        </Button>
      </Empty>
    );
  if (!detail)
    return (
      <Empty>
        <Spinner />
        {t.loading}
      </Empty>
    );
  return (
    <div
      className="pb oc-side-log"
      ref={view}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
      }}
    >
      {messages.map((m) =>
        m.entry.role === "assistant" ? (
          <div
            key={m.key}
            data-reply={m.lastId}
            data-source={m.key}
            data-task={taskId}
            data-turn={m.turnId}
            onCopy={copySelection}
          >
            <QuotePage value={citation?.entryId === m.key ? citation.chunk : undefined}>
              <MarkdownText text={m.text} />
            </QuotePage>
            <div className="acts">
              <CopyAnswer taskId={taskId} entryId={m.lastId} text={m.text} />
              <SideBranch side={side} entryId={m.lastId} />
              <Button
                size="sm"
                onClick={() =>
                  quote(client, parent, m.text, t.sideReply, {
                    taskId,
                    turnId: m.turnId,
                    entryId: m.key,
                  })
                }
              >
                {t.sideReturn}
              </Button>
            </div>
          </div>
        ) : (
          <div key={m.key} className="me">
            <div dir={direction(m.text)}>{m.text}</div>
          </div>
        ),
      )}
      {isBusy(side) ? (
        <div className="wait1" role="status">
          <Spinner />
          {t.sideWaiting}
        </div>
      ) : side.state !== "completed" ? (
        <div className="wait1" role="status">
          {t.sideFailed}
        </div>
      ) : (
        !messages.length && <Empty>{t.sideBlank}</Empty>
      )}
    </div>
  );
}

export function SidePanel({ task }: { task: Task }) {
  const keys = useKeys();
  const client = useClient();
  const store = useStore();
  const toast = useToast();
  const sides = useApp((s) => s.sides);
  const route = useRoute();
  const { selection, active, list, draft } = sideThread(client, task, sides);
  useSyncExternalStore(selection.subscribe, selection.get);
  useEffect(() => () => closeSide(client, task.taskId), [client, task.taskId]);
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const { pending, run } = useAction();
  const input = useRef<HTMLTextAreaElement>(null);
  const ime = useRef(false);
  const busy = active && isBusy(active);
  const thread = active?.taskId;
  const select = (sideId: string | null) => selection.patch({ sideId });
  // Only the receiving window may change the selected side thread.
  const source = route.page === "task" && route.panel === "side" ? route.citation : undefined;
  const quotedSide =
    source && sides.get(source.taskId)?.sideOf === task.taskId ? source : undefined;
  useEffect(() => {
    if (!quotedSide) return;
    let live = true;
    void selection.ready.then(() => {
      if (live && selection.get().sideId !== quotedSide.taskId)
        selection.patch({ sideId: quotedSide.taskId });
    });
    return () => {
      live = false;
    };
  }, [quotedSide, selection]);
  useEffect(() => {
    // The latest thread can change when a different question finishes in the background.
    let live = true;
    void selection.ready.then(() => {
      if (live && thread && selection.get().sideId === undefined)
        selection.patch({ sideId: thread });
    });
    return () => {
      live = false;
    };
  }, [selection, thread]);
  useLayoutEffect(() => {
    if (route.page !== "task" || route.panel !== "side") return;
    ime.current = false;
    function focus() {
      const el = input.current;
      if (!el || hasLayer()) return;
      const d = draft.get();
      el.focus({ preventScroll: true });
      el.setSelectionRange(d.start, d.end, d.direction);
      el.scrollTop = d.scroll;
    }
    const frame = requestAnimationFrame(focus);
    const disconnect = draft.connect(focus);
    return () => {
      cancelAnimationFrame(frame);
      disconnect();
    };
  }, [draft, route]);
  function send() {
    const original = draft.get();
    const text = original.text.trim();
    if (!text || pending || busy || ime.current) return;
    const snippet = original.parts
      .flatMap((p) => ("reference" in p ? [p.reference] : []))
      .join("\n");
    if (!thread && snippet.length > 4000) return toast(t.sideQuoteLimit);
    const body =
      thread && snippet
        ? [text, ...snippet.split(/\r?\n/).map((line) => `> ${line}`)].join("\n")
        : text;
    if (tooLong(body)) return toast(words.tooLong);
    void run(
      () =>
        once(client.engine, JSON.stringify(["side", task.taskId, thread]), async () => {
          if (thread)
            await issue(client.engine, {
              type: "send",
              taskId: thread,
              text: body,
            });
          else {
            const newTaskId = crypto.randomUUID();
            await issue(client.engine, {
              type: "ask_side",
              taskId: task.taskId,
              newTaskId,
              text,
              quote: snippet || undefined,
            });
            if (selection.get().sideId == null) select(newTaskId);
            void store.open(newTaskId).catch(() => {});
          }
          draft.sent(original);
          draft.requestFocus();
        }),
      words.failed,
    );
  }
  return (
    <>
      {list.length > 0 && (
        <div className="tl oc-side-threads">
          <select
            aria-label={t.sideHistory}
            className="el"
            value={thread ?? ""}
            onChange={(e) => select(e.currentTarget.value || null)}
          >
            {!thread && <option value="">{t.sideNew}</option>}
            {list.map((s) => (
              <option key={s.taskId} value={s.taskId}>
                {s.title || t.side}
              </option>
            ))}
          </select>
          <span className="sp" />
          {thread && (
            <Button size="sm" onClick={() => select(null)}>
              <Icon name="plus" size="s" />
              {t.sideNew}
            </Button>
          )}
        </div>
      )}
      {active ? (
        <Discussion key={thread} side={active} parent={task.taskId} />
      ) : (
        <div className="pb">
          <Empty>{t.sideBlank}</Empty>
        </div>
      )}
      <div className="oc-side-input">
        {(draft.failed || draft.missing) && (
          <div role="alert" className="t12 rd">
            {draft.failed ? draftWarning : lostImage}
          </div>
        )}
        {!!state.parts.length && (
          <div className="atts">
            {state.parts.map((p) =>
              "reference" in p && p.source ? (
                <QuotePart key={p.id} part={p} draft={draft} />
              ) : (
                <span key={p.id} className="att" title={"reference" in p ? p.reference : p.label}>
                  <Icon name="quote" size="s" />
                  <span className="el">{"reference" in p ? p.reference : p.label}</span>
                  <IconButton
                    icon="x"
                    size="sm"
                    label={words.remove + t.quote}
                    onClick={() => draft.patch({ parts: state.parts.filter((x) => x !== p) })}
                  />
                </span>
              ),
            )}
          </div>
        )}
        <div className="dsp">
          <textarea
            ref={input}
            dir={direction(state.text)}
            key={thread ?? ""}
            rows={1}
            value={state.text}
            aria-label={t.sideInput}
            placeholder={t.sideInput}
            onChange={(e) => {
              draft.patch({ text: e.currentTarget.value });
              draft.select(e.currentTarget);
            }}
            onSelect={(e) => draft.select(e.currentTarget)}
            onScroll={(e) => draft.select(e.currentTarget)}
            onCompositionStart={() => {
              ime.current = true;
            }}
            onCompositionEnd={() => {
              ime.current = false;
            }}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent) || ime.current) return;
              if (keys.match(e.nativeEvent, "send")) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy && thread ? (
            <button
              type="button"
              className="send x"
              aria-label={t.stop}
              disabled={pending}
              onClick={() => void run(() => issue(client.engine, { type: "stop", taskId: thread }))}
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button
              type="button"
              className="send"
              aria-label={words.send}
              disabled={pending || !state.text.trim()}
              onClick={send}
            >
              {pending ? <Spinner /> : <Icon name="up" />}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
