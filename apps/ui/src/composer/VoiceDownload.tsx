import type { AppClient, SpeechModel } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { owner } from "../app/ownership.ts";
import { go } from "../app/route.ts";
import { Button, IconButton, Spinner } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../kit/overlay.tsx";
import { bytes } from "../pages/settings/catalog.ts";
import { shared } from "../pages/settings/text.ts";
import { voiceText as w } from "../pages/settings/voice/text.ts";
import { firstMockMenu, mockScene } from "./model.ts";

// Follow this download across task switches. Only one control
// owns the toast, even when two composers share the same service.
const watching = new WeakMap<AppClient["speech"], () => void>();
function watch(
  speech: AppClient["speech"],
  toast: ReturnType<typeof useToast>,
  id: SpeechModel["id"],
) {
  if (watching.has(speech)) return;
  function stop() {
    off();
    watching.delete(speech);
  }
  const off = speech.subscribe((event) => {
    if (event.type !== "model" || event.model.id !== id || event.model.state === "downloading")
      return;
    stop();
    if (event.model.state === "ready") toast(w.canSpeak);
    else if (event.model.error) toast(w[event.model.error]);
    else toast(w.cancelled);
  });
  watching.set(speech, stop);
}

export function VoiceDownload({
  model,
  retry,
}: {
  model: SpeechModel | null;
  retry: () => Promise<void>;
}) {
  const client = useClient(),
    { speech } = client;
  const toast = useToast();
  const [anchor, setAnchor] = useState<Anchor>();
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  const downloading = model?.state === "downloading";
  useEffect(() => {
    if (downloading) {
      setAnchor(undefined);
      watch(speech, toast, model?.id);
    } else if (button.current && mockScene(client) === "micget" && firstMockMenu(client))
      setAnchor(anchorOf(button.current));
  }, [client, downloading, speech, toast, model?.id]);
  async function run() {
    if (busy) return;
    setBusy(true);
    setAnchor(undefined);
    try {
      if (!model) await retry();
      else if (downloading) await speech.cancelDownload({ model: model.id });
      else {
        watch(speech, toast, model?.id);
        await speech.download({ model: model.id });
      }
    } catch {
      if (!downloading) watching.get(speech)?.();
      toast(w.failed);
      await retry();
    } finally {
      setBusy(false);
    }
  }
  if (owner)
    return (
      <IconButton
        icon="mic"
        label="在主窗口设置语音"
        onClick={() => go({ page: "settings", section: "voice" })}
      />
    );
  if (model && downloading) {
    const percent = Math.min(99, Math.floor((100 * (model.received ?? 0)) / model.bytes));
    return (
      <button
        type="button"
        className="pl n t12 oc-voice-progress"
        title={w.cancelDownload}
        aria-label={`${w.progress(percent)}，${w.cancelDownload}`}
        disabled={busy}
        onClick={() => void run()}
      >
        <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--bg4)" strokeWidth="2.6" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            fill="none"
            stroke="var(--blue)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray={`${percent * 0.471} 100`}
            transform="rotate(-90 10 10)"
          />
        </svg>
        {w.progress(percent)}
      </button>
    );
  }
  const problem = !model
    ? w.statusFailed
    : model.error
      ? w[model.error]
      : model.state === "broken"
        ? w.damaged
        : undefined;
  return (
    <>
      <span className="f" ref={button}>
        <IconButton
          icon="mic"
          label={w.say}
          aria-expanded={!!anchor}
          disabled={busy}
          onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
        />
      </span>
      {problem && (
        <Button size="sm" title={problem} disabled={busy} onClick={() => void run()}>
          {model?.error ? `${w.issue[model.error]}，` : ""}
          {shared.retry}
        </Button>
      )}
      {anchor && (
        <Popover
          label={w.say}
          anchor={anchor}
          align="end"
          width={296}
          onClose={() => setAnchor(undefined)}
        >
          <div className="oc-voice-get">
            <b>{w.say}</b>
            {model && <p className="k2">{w.first(bytes(model.bytes))}</p>}
            {problem && (
              <p role="status" className="rd">
                {problem}
              </p>
            )}
            <div className="f">
              <Button size="sm" onClick={() => setAnchor(undefined)}>
                {w.decline}
              </Button>
              <Button size="sm" kind="primary" disabled={busy} onClick={() => void run()}>
                {busy && <Spinner />}
                {problem ? shared.retry : w.download}
              </Button>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}
