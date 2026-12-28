import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { voiceText as w } from "../settings/voice/text.ts";
import { phrases, prose } from "./ReadAloudText.ts";
import { localChinese, speeds, useLocalVoices } from "./ReadAloudVoices.ts";

let stopCurrent: (() => void) | undefined;

export function useReadAloud(text: () => string): { button: ReactNode; bar: ReactNode } {
  const voices = useLocalVoices();
  const {
    settings: {
      voice: { reader, rate },
    },
  } = useSettings();
  const toast = useToast();
  const route = useRoute();
  const task = route.page === "task" ? route.taskId : route.page;
  const [playing, setPlaying] = useState<{ progress: number; speed: number }>();
  const control = useRef<{ task: string; stop(): void; faster(): void } | undefined>(undefined);
  useLayoutEffect(() => {
    const stop = () => {
      if (control.current?.task === task) control.current.stop();
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [task]);
  function play() {
    const voice =
      voices.find((v) => v.voiceURI === reader) ?? voices.find((v) => v.default) ?? voices[0];
    if (!voice) return;
    const body = prose(text());
    if (!body) return toast(w.noBody);
    stopCurrent?.();
    const chunks = phrases(body);
    let index = 0,
      offset = 0,
      boundary = 0,
      speed = rate;
    let utterance: SpeechSynthesisUtterance | undefined;
    function stop() {
      if (stopCurrent !== stop) return;
      stopCurrent = undefined;
      control.current = undefined;
      setPlaying(undefined);
      speechSynthesis.cancel();
    }
    function failed() {
      stop();
      toast(w.playbackFailed);
    }
    function say() {
      const chunk = chunks[index];
      if (!chunk) return stop();
      try {
        // The OS can remove voices while a long answer is playing.
        const local = speechSynthesis
          .getVoices()
          .find((v) => localChinese(v) && v.voiceURI === voice?.voiceURI);
        if (!local) return failed();
        const from = boundary;
        const next = new SpeechSynthesisUtterance(chunk.slice(from));
        utterance = next;
        next.voice = local;
        next.lang = local.lang;
        next.rate = speed;
        const current = () => stopCurrent === stop && utterance === next;
        next.onerror = () => {
          if (current()) failed();
        };
        next.onboundary = (e) => {
          if (!current() || from + e.charIndex >= chunk.length) return;
          boundary = from + e.charIndex;
          setPlaying({ progress: (offset + boundary) / body.length, speed });
        };
        next.onend = () => {
          if (!current()) return;
          offset += chunk.length;
          boundary = 0;
          index++;
          say();
        };
        setPlaying({ progress: (offset + boundary) / body.length, speed });
        speechSynthesis.speak(next);
      } catch {
        failed();
      }
    }
    stopCurrent = stop;
    control.current = {
      task,
      stop,
      faster() {
        speed = speeds.find((v) => v > speed) ?? 1;
        utterance = undefined;
        speechSynthesis.cancel();
        say();
      },
    };
    say();
  }
  const toggle = () => {
    if (control.current) control.current.stop();
    else play();
  };
  return {
    button:
      voices.length || playing ? (
        <IconButton
          size="sm"
          icon="vol"
          label={playing ? w.stop : w.read}
          aria-pressed={!!playing}
          onClick={toggle}
        />
      ) : null,
    bar: playing && (
      <div className="ln in" style={{ marginTop: 8 }}>
        <Icon name="vol" />
        <b>{w.reading}</b>
        <span className="bar b1" style={{ flex: 1 }}>
          <i style={{ width: `${playing.progress * 100}%` }} />
        </span>
        <button type="button" className="pl" onClick={() => control.current?.faster()}>
          {w.rate(playing.speed)}
        </button>
        <Button size="sm" onClick={toggle}>
          {w.stop}
        </Button>
      </div>
    ),
  };
}
