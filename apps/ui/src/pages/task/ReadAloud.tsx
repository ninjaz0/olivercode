import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { errorCode } from "../../composer/text.ts";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { voiceText as w } from "../settings/voice/text.ts";
import { type Playing, playText } from "./ReadAloudPlayer.ts";
import { followText } from "./ReadAloudRange.ts";
import { prose } from "./ReadAloudText.ts";
import { useLocalVoices } from "./ReadAloudVoices.ts";
import "./ReadAloud.css";

const fromSelection = "oc-read-selection";
export function ReadSelection() {
  return (
    <Button
      size="sm"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        const node = range.startContainer;
        const answer = (node instanceof Element ? node : node.parentElement)?.closest(".oc-answer");
        if (answer?.dispatchEvent(new CustomEvent(fromSelection, { detail: range.cloneRange() })))
          selection.removeAllRanges();
      }}
    >
      {w.readFrom}
    </Button>
  );
}

export function ReadSample() {
  const {
    settings: { voice },
  } = useSettings();
  const read = useReadAloud(() => (voice.readLanguage === "zh" ? w.zhSample : w.enSample), true);
  return (
    <div className="sr voice-panel">
      <div className="f">
        <span>{voice.readLanguage === "zh" ? w.zhSample : w.enSample}</span>
        <span className="v">{read.button}</span>
      </div>
      {read.bar}
    </div>
  );
}

export function useReadAloud(
  text: () => string,
  sample = false,
): { button: ReactNode; bar: ReactNode } {
  const { speech } = useClient();
  const {
    settings: { voice },
  } = useSettings();
  const { reader, readLanguage, narration, onlineVoice } = voice;
  const voices = useLocalVoices(readLanguage);
  const available = voices.length > 0 || narration !== "system";
  const toast = useToast(),
    route = useRoute();
  const task = route.page === "task" ? route.taskId : route.page;
  const [playing, setPlaying] = useState<Playing>();
  const anchor = useRef<HTMLSpanElement>(null);
  const control = useRef<ReturnType<typeof playText> | undefined>(undefined);
  const key = JSON.stringify([task, reader, narration, readLanguage, onlineVoice]);
  function play(range?: Range) {
    const system =
      voices.find((v) => v.voiceURI === reader) ?? voices.find((v) => v.default) ?? voices[0];
    if (!available) return;
    const body = prose(text());
    if (!body) return toast(w.noBody);
    const el = anchor.current?.closest(".oc-answer")?.querySelector<HTMLElement>(".oc-say");
    const map = el ? followText(el, body, text()) : undefined;
    const from = range ? map?.index(range.startContainer, range.startOffset) : 0;
    if (from === undefined) return toast(w.noBody);
    let cleanup: (() => void) | undefined;
    const player = playText({
      body,
      from,
      system,
      speech,
      preferences: voice,
      update: setPlaying,
      mark: (at, len, force) => map?.mark(at, len, force),
      end(error) {
        cleanup?.();
        control.current = undefined;
        setPlaying(undefined);
        if (!error) return;
        const code = errorCode(error);
        if (code === "cancelled") return;
        if (code === "model_missing") toast(w.readerMissing);
        else if (
          code === "voice_key" ||
          code === "voice_quota" ||
          code === "voice_remote" ||
          code === "voice_timeout" ||
          code === "simulation_only"
        )
          toast(w[code]);
        else toast(w.playbackFailed);
      },
    });
    control.current = player;
    cleanup = map?.clicks(player.seek);
  }
  const start = useRef(play);
  useLayoutEffect(() => {
    start.current = play;
  });
  useLayoutEffect(() => {
    if (!key || !available) return;
    const answer = anchor.current?.closest(".oc-answer");
    const selected = (event: Event) => start.current((event as CustomEvent<Range>).detail);
    const stop = () => control.current?.stop();
    const visibility = () => {
      if (document.hidden) stop();
    };
    answer?.addEventListener(fromSelection, selected);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      answer?.removeEventListener(fromSelection, selected);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [key, available]);
  const toggle = () => (control.current ? control.current.stop() : play());
  return {
    button:
      available || playing ? (
        <span ref={anchor} className="oc-read-anchor">
          {sample ? (
            <Button size="sm" onClick={toggle}>
              {playing ? w.stop : w.tryRead}
            </Button>
          ) : (
            <IconButton
              size="sm"
              icon="vol"
              label={playing ? w.stop : w.read}
              aria-pressed={!!playing}
              onClick={toggle}
            />
          )}
        </span>
      ) : null,
    bar: playing && (
      <div className="ln in oc-read-controls">
        {playing.waiting ? <Spinner /> : <Icon name="vol" />}
        <b>{playing.paused ? w.pause : playing.waiting ? w.preparing : w.reading}</b>
        <span className="bar b1" style={{ flex: 1 }}>
          <i style={{ width: `${playing.progress * 100}%` }} />
        </span>
        <button type="button" className="pl" onClick={() => control.current?.faster()}>
          {w.rate(playing.speed)}
        </button>
        {!sample && (
          <Button size="sm" onClick={() => control.current?.follow()}>
            {w.follow}
          </Button>
        )}
        <Button size="sm" onClick={() => control.current?.pause()}>
          {playing.paused ? w.continue : w.pause}
        </Button>
        <Button size="sm" onClick={toggle}>
          {w.stop}
        </Button>
      </div>
    ),
  };
}
