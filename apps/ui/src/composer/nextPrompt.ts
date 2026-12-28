import type { Task } from "@olivercode/contracts";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { query } from "../app/workflows.ts";
import { hasLayer } from "../kit/overlay.tsx";
import type { DraftStore } from "./draft.ts";
import { maySuggest } from "./history.ts";

// Also monotonic across task switches. Nothing here is persisted to the conversation.
let revision = 0;
function empty(draft: DraftStore) {
  const d = draft.get();
  return !d.text && !d.parts.length && !d.editing && !d.plan;
}
export function useNextPrompt(
  task: Task | undefined,
  draft: DraftStore,
  input: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  composing: boolean,
  waiting: boolean,
) {
  const { engine } = useClient();
  const [focus, focused] = useState(false);
  const [hint, set] = useState<{ text: string; turnId: string }>();
  const issued = useRef<string>(undefined);
  const dismissed = useRef<string>(undefined);
  const turnId = task?.turnId,
    taskId = task?.taskId;
  const expires = (task?.endedAt ?? 0) + 180000;
  const eligible = maySuggest(task) && !waiting;
  const blank = empty(draft);
  const canShow = enabled && blank && !composing && eligible && focus;
  const text = canShow && hint?.turnId === turnId ? hint?.text : undefined;
  const dismiss = useCallback(() => {
    set(undefined);
    if (!turnId || !taskId || !enabled || dismissed.current === turnId) return;
    dismissed.current = turnId;
    void query(engine, {
      type: "suggest_prompt",
      taskId,
      turnId,
      revision: ++revision,
      empty: false,
      dismiss: true,
    }).catch(() => {});
  }, [enabled, engine, taskId, turnId]);
  // Dismiss even while the reply is being written. Deleting newly typed text
  // or coming back to this task must never revive that turn's suggestion.
  useEffect(() => {
    if (!enabled || !taskId || !turnId) return;
    let mounted = false;
    const frame = requestAnimationFrame(() => {
      mounted = true;
    });
    const off = draft.subscribe(() => {
      if (!empty(draft)) dismiss();
    });
    return () => {
      cancelAnimationFrame(frame);
      off();
      if (mounted) dismiss();
    };
  }, [enabled, taskId, turnId, draft, dismiss]);
  useEffect(() => {
    if (!enabled || !taskId || !turnId) return;
    if (!blank || composing || waiting) {
      if (composing || issued.current === turnId) dismiss();
      return;
    }
    if (!canShow || dismissed.current === turnId) return;
    let live = true;
    const valid = () =>
      live &&
      input.current !== null &&
      document.activeElement === input.current &&
      document.hasFocus() &&
      !hasLayer() &&
      empty(draft) &&
      !input.current.value &&
      Date.now() < expires &&
      dismissed.current !== turnId;
    // A frame lets compositionstart, layer changes and React's initial remount settle.
    const frame = requestAnimationFrame(async () => {
      await draft.ready;
      if (!valid()) return;
      issued.current = turnId;
      const version = ++revision;
      try {
        const r = await query(engine, {
          type: "suggest_prompt",
          taskId,
          turnId,
          revision: version,
          empty: true,
        });
        if (
          valid() &&
          r.turnId === turnId &&
          r.taskId === taskId &&
          r.revision === version &&
          r.text?.trim() &&
          Array.from(r.text).length <= 160
        )
          set({ text: r.text, turnId });
      } catch {
        // A suggestion is optional. Never retry or interrupt typing.
      }
    });
    const timer = setTimeout(dismiss, Math.max(0, expires - Date.now()));
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (issued.current === turnId) dismiss();
    };
  }, [
    engine,
    taskId,
    turnId,
    enabled,
    canShow,
    blank,
    composing,
    waiting,
    expires,
    input,
    draft,
    dismiss,
  ]);
  useEffect(() => {
    const blur = () => focused(false);
    const activate = () => focused(document.activeElement === input.current);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", activate);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", activate);
    };
  }, [input]);
  return {
    text,
    focused,
    dismiss,
    accept() {
      if (
        text &&
        empty(draft) &&
        input.current === document.activeElement &&
        document.hasFocus() &&
        !hasLayer() &&
        Date.now() < expires &&
        dismissed.current !== turnId
      ) {
        dismiss();
        draft.insert(text);
      }
    },
  };
}
