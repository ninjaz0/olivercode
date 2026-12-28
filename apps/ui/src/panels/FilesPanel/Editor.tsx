import type { FileContent } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FilePosition } from "../../app/route.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import type { Draft } from "./draft.ts";
import { draftRange } from "./location.ts";
import { t } from "./text.ts";

export function Editor({
  draft,
  position,
  close,
  font,
  wrap,
}: {
  draft: Draft;
  position?: FilePosition;
  close: () => void;
  font: string;
  wrap: boolean;
}) {
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const keys = useKeys();
  const input = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<"compare" | "discard">();
  const conflict = state.conflict;
  const toast = useToast();
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    if (position) {
      const { row, start, end } = draftRange(el.value, position);
      const height = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
      draft.selection = { start, end, top: Math.max(0, row * height - el.clientHeight / 2) };
    }
    el.focus({ preventScroll: true });
    el.setSelectionRange(draft.selection.start, draft.selection.end);
    el.scrollTop = draft.selection.top;
    return () => {
      if (draft.composing) {
        draft.composing = false;
        draft.schedule();
      }
    };
  }, [draft, position]);
  useEffect(() => {
    if (conflict) setView("compare");
  }, [conflict]);
  const showDisk = (item: FileContent) =>
    item.kind === "text" ? item.text : item.kind === "missing" ? t.missingDisk : t.binaryDisk;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(state.value);
      toast(t.copiedDraft);
    } catch {
      toast(t.copyError);
    }
  };
  return (
    <>
      {(conflict || state.error || state.saving) && (
        <div className="files-message f" role="status">
          {state.saving ? (
            <>
              <Spinner />
              {t.saving}
            </>
          ) : (
            (state.error ?? t.conflict)
          )}
          <span className="sp" />
          {!state.saving &&
            (conflict ? (
              <Button size="sm" onClick={() => setView("compare")}>
                {t.compare}
              </Button>
            ) : (
              <Button size="sm" onClick={() => void draft.save()}>
                {t.retry}
              </Button>
            ))}
        </div>
      )}
      <textarea
        className="fe m"
        ref={input}
        spellCheck={false}
        aria-label={t.content}
        wrap={wrap ? "soft" : "off"}
        style={{ fontFamily: font || undefined }}
        value={state.value}
        onCompositionStart={() => {
          draft.composing = true;
        }}
        onCompositionEnd={(e) => {
          draft.composing = false;
          draft.edit(e.currentTarget.value);
        }}
        onSelect={(e) => {
          draft.selection.start = e.currentTarget.selectionStart;
          draft.selection.end = e.currentTarget.selectionEnd;
        }}
        onScroll={(e) => {
          draft.selection.top = e.currentTarget.scrollTop;
        }}
        onChange={(e) => draft.edit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (keys.match(e.nativeEvent, "saveFile") && !draft.composing) {
            e.preventDefault();
            e.stopPropagation();
            if (conflict) setView("compare");
            else
              void draft.save().then((ok) => {
                if (ok) toast(t.saved);
              });
          }
        }}
      />
      {view === "compare" && conflict && (
        <Sheet width={790} label={t.conflict} onClose={() => setView(undefined)}>
          <h3>{t.conflict}</h3>
          <div className="files-compare two">
            <div>
              <b>{t.mine}</b>
              <pre className="path">{state.value}</pre>
            </div>
            <div>
              <b>{t.disk}</b>
              <pre className="path">{showDisk(conflict)}</pre>
            </div>
          </div>
          {state.error && <p role="alert">{state.error}</p>}
          <div className="bs">
            <Button disabled={state.saving} onClick={() => setView(undefined)}>
              {t.later}
            </Button>
            <Button disabled={state.saving} onClick={() => void copy()}>
              {t.copyDraft}
            </Button>
            <Button disabled={state.saving} onClick={() => setView("discard")}>
              {t.useDisk}
            </Button>
            <Button
              disabled={state.saving}
              onClick={async () => {
                const copy = await draft.keepBoth();
                if (copy) toast(t.kept(copy.path));
                if (copy?.finished) close();
              }}
            >
              {t.keepBoth}
            </Button>
            {conflict.kind === "text" && !conflict.truncated && (
              <Button
                kind="primary"
                disabled={state.saving}
                onClick={async () => {
                  if (await draft.save(conflict)) {
                    toast(t.saved);
                    close();
                  }
                }}
              >
                {state.saving ? <Spinner /> : t.useMine}
              </Button>
            )}
          </div>
        </Sheet>
      )}
      {view === "discard" && (
        <Sheet label={t.confirm} onClose={() => setView("compare")}>
          <h3>{t.confirm}</h3>
          <p>{t.discard}</p>
          <div className="bs">
            <Button onClick={() => setView("compare")}>{t.cancel}</Button>
            <Button kind="danger" onClick={close}>
              {t.useDisk}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
