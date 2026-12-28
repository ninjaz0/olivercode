import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useRoute } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { Button, Icon, IconButton, Spinner } from "../kit/basic.tsx";
import { hasLayer, useToast } from "../kit/overlay.tsx";
import { demoCapture } from "../mock/speech.ts";
import { voiceText as w } from "../pages/settings/voice/text.ts";
import { isComposing } from "./model.ts";
import { errorCode } from "./text.ts";
import { capture } from "./VoiceCapture.ts";
import { VoiceDownload } from "./VoiceDownload.tsx";
import { useSpeechModel } from "./VoiceModel.ts";
import { record, type State } from "./VoiceSession.ts";
import "./Voice.css";

export interface Voice {
  shortcut?: (code: string) => void;
  active: boolean;
  button: ReactNode;
  bar: ReactNode;
  finishAndSend(background: boolean): void;
}
interface Options {
  projectDir?: string;
  disabled?: boolean;
  composing?: boolean;
  submit?: { label: string; run: (background: boolean) => void };
  onText: (text: string) => void;
}
const bars = Array.from({ length: 36 }, (_, i) => i);
export function useRecording({ projectDir, disabled, composing, submit, onText }: Options) {
  const { speech, shell } = useClient();
  const {
    settings: { voice },
  } = useSettings();
  const route = useRoute();
  const task = route.page === "task" ? route.taskId : route.page;
  const toast = useToast();
  const [state, setState] = useState<State>();
  const ime = useRef(composing);
  const active = useRef<ReturnType<typeof record> | undefined>(undefined);
  const requested = useRef<boolean | undefined>(undefined);
  const [result, setResult] = useState<{ scope: string; text: string; background?: boolean }>();
  const [send, setSend] = useState<{ scope: string; background: boolean }>();
  const demo = typeof window !== "undefined" && !window.olivercode;
  const blocked = !!disabled || !voice.input;
  const gesture = useRef<AbortController | undefined>(undefined);
  const scope = JSON.stringify([task, projectDir, blocked, voice.microphone]);
  const owner = useRef(scope);
  const reset = useCallback(() => {
    active.current = undefined;
    requested.current = undefined;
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
  function finishAndSend(background: boolean) {
    if (composing || blocked || state?.phase !== "listening" || requested.current !== undefined)
      return;
    if (submit) requested.current = background;
    finish();
  }
  // Keep the IME's live selection intact. Insert only after composition commits,
  // then let the freshly rendered composer run its normal submission checks.
  useLayoutEffect(() => {
    ime.current = composing;
    if (composing || !submit) requested.current = undefined;
    if (!result) return;
    if (result.scope !== scope || blocked) return setResult(undefined);
    if (composing) return;
    setResult(undefined);
    onText(result.text);
    if (submit && result.background !== undefined)
      setSend({ scope, background: result.background });
  }, [scope, result, composing, submit, onText, blocked]);
  useLayoutEffect(() => {
    if (!send) return;
    setSend(undefined);
    if (send.scope === scope && !blocked && !composing && !state) submit?.run(send.background);
  }, [send, scope, blocked, composing, submit, state]);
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
    if (active.current || blocked || composing) return;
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
        const background = requested.current;
        reset();
        if (meterOnly) toast(heard ? w.working : w.silence);
        else if (text) setResult({ text, scope, background });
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
      if (active.current && e.key === "Escape" && !ime.current && !isComposing(e) && !hasLayer()) {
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
    if (active.current || blocked || composing) return;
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
      disabled={blocked || composing}
      onPointerDown={(e) => {
        if (e.button === 0 && e.isPrimary) {
          e.preventDefault();
          press(e.pointerId);
        }
      }}
      onKeyDown={(e) => {
        if (!e.repeat && !isComposing(e.nativeEvent) && (e.key === " " || e.key === "Enter")) {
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
        {submit && (
          <button
            type="button"
            className="send"
            aria-label={submit.label}
            title={submit.label}
            disabled={state.phase !== "listening" || composing}
            onClick={() => finishAndSend(false)}
          >
            <Icon name="up" />
          </button>
        )}
      </div>
    </div>
  );
  return {
    start,
    finishAndSend,
    active: !!state,
    button,
    bar,
    shortcut: (code: string) => (active.current ? finish() : press(code)),
  };
}

export function useVoice(options: Options): Voice {
  const {
    settings: { voice },
  } = useSettings();
  const { model, retry } = useSpeechModel(voice.input);
  const recording = useRecording(options);
  return {
    active: recording.active,
    shortcut: voice.input && model?.state === "ready" ? recording.shortcut : undefined,
    finishAndSend: recording.finishAndSend,
    button:
      !voice.input ||
      model === undefined ||
      model?.state === "unsupported" ? null : model?.state === "ready" ? (
        recording.button
      ) : (
        <VoiceDownload model={model} retry={retry} />
      ),
    bar: recording.bar,
  };
}
