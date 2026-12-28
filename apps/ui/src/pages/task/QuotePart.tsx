import { useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useStore } from "../../app/store.ts";
import { type DraftStore, draftFor, type Part } from "../../composer/draft.ts";
import { VoiceComment } from "../../composer/VoiceComment.tsx";
import { Button, IconButton } from "../../kit/basic.tsx";
import { anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { copyQuote, quoted } from "./citations.ts";
import { t } from "./text.ts";

export function QuotePart({
  part,
  draft,
  inline,
}: {
  part: Extract<Part, { reference: string }>;
  draft: DraftStore;
  inline?: boolean;
}) {
  const [anchor, setAnchor] = useState<ReturnType<typeof anchorOf>>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const toast = useToast(),
    store = useStore(),
    client = useClient();
  const { source, label, comment } = part;
  if (!source) return null;
  function annotate(value: string) {
    if (!source) return;
    const reference = [
      quoted(source, label).reference,
      value.trim() ? `${t.annotation}　${value}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    draft.patch({
      parts: draft
        .get()
        .parts.map((p) => (p.id === part.id ? { ...part, comment: value, reference } : p)),
    });
  }
  function jump() {
    if (!source) return;
    const data = store.get();
    const side = data.sides.get(source.taskId);
    const taskId = side?.sideOf ?? source.taskId;
    if (!data.tasks.has(taskId)) return toast(t.sourceGone);
    if (side) draftFor(client, JSON.stringify([taskId]), true).patch({ sideId: side.taskId });
    go({ page: "task", taskId, panel: side ? "side" : undefined, citation: { ...source } });
  }
  return (
    <span className={inline ? "f oc-citation" : "att oc-citation"} title={part.reference}>
      <button
        type="button"
        className="bl el"
        aria-label={`${t.backToQuote} ${source.text.slice(0, 30)}`}
        onClick={jump}
      >
        {label} · {source.text.slice(0, 42)}
      </button>
      <Button size="sm" onClick={(e) => setAnchor(anchorOf(e.currentTarget))}>
        <span className="el">{comment || t.annotate}</span>
      </Button>
      <IconButton
        size="sm"
        label={t.copyQuote}
        icon="copy"
        onClick={() =>
          void copyQuote({ ...part, source }).then(
            () => toast(t.copied),
            () => toast(t.copyFailed),
          )
        }
      />
      {!inline && (
        <IconButton
          size="sm"
          label={`${t.close} ${label}`}
          icon="x"
          onClick={() => draft.patch({ parts: draft.get().parts.filter((p) => p.id !== part.id) })}
        />
      )}{" "}
      {anchor && (
        <Popover
          anchor={anchor}
          width={340}
          label={t.annotate}
          onClose={() => setAnchor(undefined)}
        >
          <div className="oc-opinion">
            <blockquote>{source.text}</blockquote>
            <textarea
              rows={3}
              className="bare"
              placeholder={t.annotate}
              aria-label={t.annotation}
              value={comment ?? ""}
              ref={editor}
              onChange={(e) => annotate(e.currentTarget.value)}
            />
            <div className="f">
              <VoiceComment id={`quote/${part.id}`} editor={editor} onChange={annotate} />
              <span className="sp" />
              <Button size="sm" onClick={() => setAnchor(undefined)}>
                {t.close}
              </Button>
            </div>
          </div>
        </Popover>
      )}
    </span>
  );
}
