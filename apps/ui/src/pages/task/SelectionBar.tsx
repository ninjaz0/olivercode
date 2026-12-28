import type { Task } from "@olivercode/contracts";
import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useClient } from "../../app/client.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { draftFor } from "../../composer/draft.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { hasLayer } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { citeRange, pasteQuote, quoted } from "./citations.ts";
import { ReadSelection } from "./ReadAloud.tsx";
import { askAbout, sideThread, workspaceReady } from "./side.ts";
import { t } from "./text.ts";

function selected(view: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const first = range.startContainer;
  const body = (first instanceof Element ? first : first.parentElement)?.closest(
    "[data-source] .oc-say",
  );
  if (
    !body?.contains(range.endContainer) ||
    (!view.contains(body) && !body.closest(".oc-side-log"))
  )
    return;
  const text = citeRange(body, range);
  if (!text) return;
  const rect = range.getBoundingClientRect();
  const history = (body.closest(".oc-side-log") ?? view).getBoundingClientRect();
  const answer = body.getBoundingClientRect();
  if (!rect.height || rect.bottom < history.top || rect.top > history.bottom) return;
  // Leave every line of the answer readable, including when the selection spans the viewport.
  const top =
    answer.top - history.top >= 46
      ? answer.top - 46
      : history.bottom - answer.bottom >= 46
        ? answer.bottom + 5
        : Math.max(4, history.top - 43);
  return {
    text,
    side: !!body.closest(".oc-side-log"),
    readable: !!body.closest(".oc-answer")?.querySelector(".oc-read-anchor"),
    top,
    left: Math.max(6, Math.min(rect.left, history.right - 196, innerWidth - 196)),
  };
}

export function SelectionBar({ task, view }: { task: Task; view: RefObject<HTMLElement | null> }) {
  const client = useClient();
  const keys = useKeys();
  const store = useStore();
  const side = useApp((s) => s.agents.get(task.agentId)?.status.capabilities.readOnly);
  const enabled = workspaceReady(task) && task.box !== "archived";
  const box = useRef<HTMLFieldSetElement>(null);
  const [value, setValue] = useState<ReturnType<typeof selected>>();
  useEffect(() => {
    const el = view.current;
    if (!enabled || !el) return;
    let frame = 0;
    const close = () => setValue(undefined);
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!box.current?.contains(document.activeElement))
          setValue(hasLayer() ? undefined : selected(el));
      });
    };
    function down(event: PointerEvent) {
      if (event.target instanceof Node && !box.current?.contains(event.target)) close();
    }
    function key(e: KeyboardEvent) {
      const bar = box.current;
      if (!bar || e.isComposing || hasLayer()) return;
      if (keys.match(e, "quote") && el) {
        const selection = selected(el);
        if (!selection) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        window.getSelection()?.removeAllRanges();
        draftFor(client, task.taskId).add(
          quoted(selection.text, selection.side ? t.sideReply : t.quote),
        );
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (bar.contains(document.activeElement)) view.current?.focus({ preventScroll: true });
        close();
      } else if (e.key === "Tab" && !bar.contains(document.activeElement)) {
        e.preventDefault();
        bar.querySelector("button")?.focus({ preventScroll: true });
      }
    }
    function paste(e: ClipboardEvent) {
      if (!(e.target instanceof HTMLTextAreaElement)) return;
      if (e.target.closest(".oc-composer")) pasteQuote(e, draftFor(client, task.taskId));
      if (e.target.closest(".oc-side-input"))
        pasteQuote(e, sideThread(client, task, store.get().sides).draft);
      if (e.defaultPrevented) e.stopPropagation();
    }
    document.addEventListener("paste", paste, true);
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    el.addEventListener("scroll", close);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("paste", paste, true);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      el.removeEventListener("scroll", close);
    };
  }, [enabled, view, keys, client, store, task]);
  if (!value || !enabled) return null;
  function applySelection(toSide: boolean) {
    if (!value) return;
    setValue(undefined);
    window.getSelection()?.removeAllRanges();
    if (toSide) askAbout(client, task, store.get().sides, value.text);
    else draftFor(client, task.taskId).add(quoted(value.text, value.side ? t.sideReply : t.quote));
  }
  return createPortal(
    <div className="ly">
      <fieldset
        className="pop f oc-quote"
        ref={box}
        aria-label={t.quoteActions}
        style={{ left: value.left, top: value.top }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setValue(undefined);
        }}
      >
        <Button
          size="sm"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applySelection(false)}
        >
          <Icon name="quote" size="s" />
          {t.quote}
        </Button>
        {side && !value.side && (
          <Button
            size="sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySelection(true)}
          >
            <Icon name="msg" size="s" />
            {t.side}
          </Button>
        )}
        {value.readable && <ReadSelection />}
      </fieldset>
    </div>,
    document.querySelector(".win") ?? document.body,
  );
}
