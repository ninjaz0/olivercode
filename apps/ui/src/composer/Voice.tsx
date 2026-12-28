import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useRoute } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { Button, IconButton, Spinner } from "../kit/basic.tsx";
import { hasLayer, useToast } from "../kit/overlay.tsx";
import { demoCapture } from "../mock/speech.ts";
import { voiceText as w } from "../pages/settings/voice/text.ts";
import { errorCode } from "./text.ts";
import { capture } from "./VoiceCapture.ts";
import { useSpeechModel } from "./VoiceModel.ts";
import { record, type State } from "./VoiceSession.ts";
import "./Voice.css";

export interface Voice {
  active: boolean;
  button: ReactNode;
  bar: ReactNode;
}
interface Options {
  projectDir?: string;
  disabled?: boolean;
  onText: (text: string) => void;
}
const bars = Array.from({ length: 36 }, (_, i) => i);
export function useRecording({ projectDir, disabled, onText }: Options) {
  const { speech, shell } = useClient();
  const {
    settings: { voice },
  } = useSettings();
  const route = useRoute();
  const task = route.page === "task" ? route.taskId : route.page;
  const toast = useToast();
  const [state, setState] = useState<State>();
  const active = useRef<ReturnType<typeof record> | undefined>(undefined);
  const callback = useRef(onText);
  callback.current = onText;
  const demo = typeof window !== "undefined" && !window.olivercode;
  const blocked = !!disabled || !voice.input;
  const gesture = useRef<AbortController | undefined>(undefined);
  const scope = JSON.stringify([task, projectDir, blocked, voice.microphone]);
  const owner = useRef(scope);
  const reset = useCallback(() => {
    active.current = undefined;
    gesture.current?.abort();
    setState(undefined);
  }, []);
  const cancel = useCallback(() => {
    active.current?.cancel();
    reset();
  }, [reset]);
  function finish() {
    void active.current?.finish();
  }
  function failed(error: unknown) {
    reset();
    const code = error instanceof DOMException ? error.name : errorCode(error);
    if (code === "NotAllowedError" || code === "denied" || code === "SecurityError") {
      toast({
        text: w.denied,
        action: {
          label: w.settings,
          run: () => void shell.openMicrophoneSettings({}).catch(() => toast(w.openFailed)),
        },
      });
    } else if (code === "NotFoundError" || code === "missing") toast(w.missing);
    else if (code === "NotReadableError" || code === "AbortError") toast(w.occupied);
    else if (code === "unplugged" || code === "OverconstrainedError") toast(w.unplugged);
    else if (code === "speech_busy") toast(w.busy);
    else if (code !== "cancelled") toast(code === "capture_failed" ? w.micFailed : w.speechFailed);
  }
  function start(meterOnly = false) {
    if (active.current || blocked) return;
    owner.current = scope;
    active.current = record({
      speech,
      settings: voice,
      dir: projectDir,
      meterOnly,
      open: demo ? demoCapture : (input) => capture(shell, input),
      update: setState,
      failed,
      complete(text, heard) {
        reset();
        if (meterOnly) toast(heard ? w.working : w.silence);
        else if (text) callback.current(text);
        else toast(w.noSpeech);
      },
    });
  }
  useLayoutEffect(() => {
    const stop = () => {
      if (active.current && owner.current === scope) cancel();
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    const key = (e: KeyboardEvent) => {
      if (active.current && e.key === "Escape" && !e.isComposing && !hasLayer()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stop();
      }
    };
    const off = shell.subscribe((event) => {
      if (event.type === "window" && !event.visible) stop();
    });
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("keydown", key, true);
    return () => {
      stop();
      off();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("keydown", key, true);
    };
  }, [shell, scope, cancel]);
  function press(button: number | string) {
    if (active.current || blocked) return;
    start();
    const since = performance.now();
    const controller = new AbortController();
    gesture.current = controller;
    const options = { capture: true, signal: controller.signal };
    const release = () => {
      controller.abort();
      if (voice.press === "hold" || (voice.press === "auto" && performance.now() - since >= 350))
        finish();
    };
    // The initiating button unmounts when the toolbar switches to the meter.
    if (typeof button === "number") {
      window.addEventListener(
        "pointerup",
        (e) => {
          if (e.pointerId === button) release();
        },
        options,
      );
      window.addEventListener(
        "pointercancel",
        (e) => {
          if (e.pointerId === button) cancel();
        },
        options,
      );
    } else
      window.addEventListener(
        "keyup",
        (e) => {
          if (e.code === button) {
            e.preventDefault();
            release();
          }
        },
        options,
      );
    window.addEventListener("blur", cancel, { signal: controller.signal });
  }
  const button = (
    <IconButton
      icon="mic"
      label={w.say}
      disabled={blocked}
      onPointerDown={(e) => {
        if (e.button === 0 && e.isPrimary) {
          e.preventDefault();
          press(e.pointerId);
        }
      }}
      onKeyDown={(e) => {
        if (!e.repeat && !e.nativeEvent.isComposing && (e.key === " " || e.key === "Enter")) {
          e.preventDefault();
          press(e.code);
        }
      }}
      onClick={(e) => {
        if (e.detail === 0) start();
      }}
    />
  );
  const partial = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (state?.partial && partial.current) partial.current.scrollTop = partial.current.scrollHeight;
  }, [state?.partial]);
  const bar = state && (
    <div className="oc-voice">
      {state.partial && (
        <div ref={partial} className="oc-partial k2" role="status">
          {state.partial}
        </div>
      )}
      <div className="f oc-listen">
        {state.phase === "listening" ? <span className="live" /> : <Spinner />}
        <b role="status">{demo && state.phase === "listening" ? w.mock : w[state.phase]}</b>
        <span className="wave" aria-hidden="true">
          {bars.map((i) => (
            <i
              key={i}
              style={{ transform: `scaleY(${0.12 + 0.88 * (state.levels.at(i - 36) ?? 0)})` }}
            />
          ))}
        </span>
        <span className="n k2">
          {Math.floor(state.seconds / 60)}:{String(state.seconds % 60).padStart(2, "0")}
        </span>
        <Button size="sm" onClick={cancel}>
          {w.cancel}
        </Button>
        <Button size="sm" kind="primary" disabled={state.phase !== "listening"} onClick={finish}>
          {w.done}
        </Button>
      </div>
    </div>
  );
  return { start, active: !!state, button, bar };
}

export function useVoice(options: Options): Voice {
  const {
    settings: { voice },
  } = useSettings();
  const { model } = useSpeechModel(voice.input);
  const recording = useRecording(options);
  return {
    active: recording.active,
    button: voice.input && model?.state === "ready" ? recording.button : null,
    bar: recording.bar,
  };
}
