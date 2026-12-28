import type { Recording } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../kit/overlay.tsx";
import { voiceText as w } from "../pages/settings/voice/text.ts";
import { attachment, type DraftStore } from "./draft.ts";
import { errorCode } from "./text.ts";
import { usePreview } from "./VoiceAudio.ts";

export function ClipActions({
  clip,
  removed,
  draft,
  attached,
}: {
  clip: Recording;
  removed: () => void;
  draft?: DraftStore;
  attached?: () => void;
}) {
  const { speech } = useClient(),
    toast = useToast();
  const { play, playing, stop } = usePreview();
  const [busy, setBusy] = useState(false);
  const clipId = clip.clipId;
  async function perform(action: "saveCopy" | "erase" | "attach") {
    if (busy) return;
    setBusy(true);
    stop();
    try {
      if (action === "attach" && draft) {
        const before = draft.get();
        const { path } = await speech.attach({ clipId });
        if (
          draft.retired ||
          before.stack !== draft.get().stack ||
          before.editing !== draft.get().editing
        )
          return;
        draft.attach(attachment({ type: "file", path }, w.audioFile));
        toast(w.attached);
        attached?.();
      } else if (action === "erase") {
        await speech.erase({ clipId });
        removed();
      } else await speech.saveCopy({ clipId });
    } catch (error) {
      if (errorCode(error) !== "cancelled") toast(w.clipFailed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="oc-clip-actions f">
      <Button
        size="sm"
        disabled={busy}
        onClick={() => void play(async () => (await speech.listen({ clipId })).audio)}
      >
        {playing ? w.stop : w.replay}
      </Button>
      <Button size="sm" disabled={busy} onClick={() => void perform("saveCopy")}>
        {w.saveCopy}
      </Button>
      <Button size="sm" disabled={busy} onClick={() => void perform("erase")}>
        {w.remove}
      </Button>
      {draft && (
        <Button size="sm" kind="primary" disabled={busy} onClick={() => void perform("attach")}>
          {w.attach}
        </Button>
      )}
    </div>
  );
}
export function VoiceClip({
  clip,
  draft,
  removed,
}: {
  clip: Recording;
  draft: DraftStore;
  removed: () => void;
}) {
  const [anchor, setAnchor] = useState<Anchor>();
  return (
    <>
      <Button size="sm" onClick={(e) => setAnchor(anchorOf(e.currentTarget))}>
        {w.originalAudio}
      </Button>
      {anchor && (
        <Popover
          width={346}
          label={w.originalAudio}
          anchor={anchor}
          onClose={() => setAnchor(undefined)}
          align="end"
        >
          <div className="oc-clip-menu">
            <b>
              {w.originalAudio} · {Math.ceil(clip.seconds)} {w.seconds}
            </b>
            <p className="k2">{w.onlyFile}</p>
            <ClipActions
              draft={draft}
              clip={clip}
              removed={removed}
              attached={() => setAnchor(undefined)}
            />
          </div>
        </Popover>
      )}
    </>
  );
}
