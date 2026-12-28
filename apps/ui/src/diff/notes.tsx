import type { EnginePort } from "@olivercode/contracts";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { onReleased } from "../app/ownership.ts";
import { Autosave } from "../composer/save.ts";
import { draftWarning } from "../composer/text.ts";
import { VoiceComment } from "../composer/VoiceComment.tsx";
import { Button, Icon, IconButton } from "../kit/basic.tsx";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { type CommentLine, cellId, visibleText } from "./display.ts";
import { text } from "./text.ts";

export interface LineNote {
  taskId: string;
  turnId: string;
  scope: "turn" | "task";
  path: string;
  side: CommentLine["side"];
  number: number;
  lineText: string;
  text: string;
}
// Return false or reject to keep the notes in the panel for a retry.
export type SendNotes = (
  notes: LineNote[],
) => void | boolean | Promise<void> | Promise<boolean | undefined>;
type Location = Omit<LineNote, "text">;
type Draft = Location & { value: string; start: number; end: number };
interface Review {
  open: Map<string, boolean>;
  seen: Map<string, string>;
  active?: Draft;
  notes: LineNote[];
  sending?: boolean;
  localOnly?: boolean;
  failed?: boolean;
}

function createReview(engine: EnginePort, id: string) {
  let state: Review = { open: new Map(), seen: new Map(), notes: [] };
  const listeners = new Set<() => void>();
  const drafts = new Map<string, Draft>();
  function update(value: Partial<Review>) {
    state = { ...state, ...value };
    if ("active" in value || "notes" in value || "seen" in value) save.change();
    for (const l of listeners) l();
  }
  const key = (where: Location) => JSON.stringify([where.path, cellId(where)]);
  const save = new Autosave(
    engine,
    JSON.parse(id)[0],
    `review${id}`,
    () => ({
      body: {
        kind: "review",
        drafts: [...drafts.values()],
        notes: state.notes,
        seen: [...state.seen],
        active: state.active && key(state.active),
      },
    }),
    (r, edited) => {
      const b = r.body;
      if (b?.kind !== "review") throw new Error("draft");
      for (const d of b.drafts) if (!drafts.has(key(d))) drafts.set(key(d), d);
      state = {
        ...state,
        notes: [...b.notes, ...state.notes],
        seen: new Map([...(b.seen ?? []), ...state.seen]),
        active: edited ? state.active : b.active ? drafts.get(b.active) : undefined,
      };
      for (const l of listeners) l();
    },
    (localOnly) => update({ localOnly }),
  );
  function start(where: Location) {
    const active = drafts.get(key(where)) ?? { ...where, value: "", start: 0, end: 0 };
    drafts.set(key(where), active);
    update({ active });
  }
  function close(draft: Draft, add: boolean) {
    if (add && !draft.value.trim()) return;
    drafts.delete(key(draft));
    const { value, start: _start, end: _end, ...where } = draft;
    update({
      active: undefined,
      notes: add ? [...state.notes, { ...where, text: value.trim() }] : state.notes,
    });
  }
  async function send(onNotes: SendNotes) {
    if (state.sending || !state.notes.length) return;
    const batch = state.notes;
    update({ sending: true, failed: false });
    try {
      const accepted = await onNotes(batch.map((n) => ({ ...n })));
      if (accepted === false) update({ failed: true });
      else update({ notes: state.notes.filter((n) => !batch.includes(n)) });
    } catch {
      update({ failed: true });
    } finally {
      update({ sending: false });
    }
  }
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    changed: () => save.change(),
    start,
    close,
    send,
    update,
  };
}
const reviews = new WeakMap<EnginePort, Map<string, ReturnType<typeof createReview>>>();
onReleased((client, id) => reviews.get(client.engine)?.delete(id));
export function useReview(engine: EnginePort, id: string) {
  const map = reviews.get(engine) ?? new Map<string, ReturnType<typeof createReview>>();
  reviews.set(engine, map);
  const review = map.get(id) ?? createReview(engine, id);
  map.set(id, review);
  const state = useSyncExternalStore(review.subscribe, review.get);
  return { ...state, ...review };
}

export function Editor({
  draft,
  changed,
  close,
}: {
  draft: Draft;
  changed: () => void;
  close: (draft: Draft, add: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(draft.value);
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(draft.start, draft.end);
    input.parentElement?.scrollIntoView({ block: "nearest" });
  }, [draft]);
  function write(value: string) {
    draft.value = value;
    changed();
    setValue(value);
  }
  return (
    <div className="note">
      <input
        ref={ref}
        placeholder={text.note}
        aria-label={text.note}
        value={value}
        onSelect={(e) => {
          draft.start = e.currentTarget.selectionStart ?? 0;
          draft.end = e.currentTarget.selectionEnd ?? 0;
        }}
        onChange={(e) => write(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close(draft, e.key === "Enter");
          }
        }}
      />
      <VoiceComment
        id={`note/${JSON.stringify([draft.taskId, draft.turnId, draft.path, draft.side, draft.number])}`}
        editor={ref}
        onChange={write}
      />
      <Button size="sm" onClick={() => close(draft, false)}>
        {text.cancel}
      </Button>
      <Button size="sm" kind="primary" disabled={!value.trim()} onClick={() => close(draft, true)}>
        {text.add}
      </Button>
    </div>
  );
}

export function Notes({
  cwd,
  review,
  onNotes,
}: {
  cwd: string;
  review: ReturnType<typeof useReview>;
  onNotes?: SendNotes;
}) {
  const { notes, sending, failed, update, send } = review;
  if (!notes.length && !review.localOnly) return null;
  return (
    <div className="oc-notes">
      {review.localOnly && (
        <span className="rd" role="alert">
          {draftWarning}
        </span>
      )}
      {notes.map((n, index) => (
        <div className="f" key={JSON.stringify([n.path, n.side, n.number, n.text, index])}>
          <Icon name="msg" size="s" />
          <PathLabel path={n.path} cwd={cwd} /> <span>· {text.line(n.side, n.number)}</span>
          <span className="el k2" title={visibleText(n.text)}>
            {visibleText(n.text)}
          </span>
          <span className="sp" />
          <IconButton
            size="sm"
            disabled={sending}
            icon="x"
            label={text.removeNote}
            onClick={() => update({ notes: notes.filter((x) => x !== n) })}
          />
        </div>
      ))}
      {failed && (
        <span role="alert" className="rd">
          {text.noteError}
        </span>
      )}
      {onNotes && notes.length > 0 && (
        <Button size="sm" disabled={sending} onClick={() => void send(onNotes)}>
          {sending ? text.waiting : text.giveNotes(notes.length)}
        </Button>
      )}
    </div>
  );
}
