import type { AppClient, AppSettings } from "@olivercode/contracts";
import { pathKey } from "../pages/settings/operations.ts";
import type { Capture, Input } from "./VoiceCapture.ts";

export type State = {
  phase: "preparing" | "listening" | "finishing";
  seconds: number;
  levels: number[];
  partial: string;
};
type VoiceSettings = AppSettings["voice"];
export function vocabularyFor(settings: VoiceSettings, dir?: string) {
  const local =
    dir && Object.entries(settings.folderWords).find(([key]) => pathKey(key) === pathKey(dir))?.[1];
  return [...new Set([...(local || []), ...settings.words])];
}
export function record(options: {
  speech: AppClient["speech"];
  settings: VoiceSettings;
  dir?: string;
  meterOnly: boolean;
  open: (input: Input) => Promise<Capture>;
  update: (state: State) => void;
  complete: (text: string, heard: boolean) => void;
  failed: (error: unknown) => void;
}) {
  const { speech, settings, dir, meterOnly, open, update, complete, failed } = options;
  const sessionId = crypto.randomUUID();
  const abort = new AbortController(),
    signal = abort.signal;
  let state: State = { phase: "preparing", seconds: 0, levels: [], partial: "" };
  let mic: Capture | undefined,
    seq = 0,
    bytes = 0,
    heard = false,
    started = false,
    finishing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const stop = speech.subscribe((event) => {
    if (event.type === "partial" && event.sessionId === sessionId) change({ partial: event.text });
  });
  function change(next: Partial<State>) {
    if (signal.aborted) return;
    state = { ...state, ...next };
    update(state);
  }
  function close(cancel: boolean) {
    if (signal.aborted) return;
    abort.abort();
    stop();
    clearTimeout(timer);
    mic?.close();
    if (cancel && started) void speech.cancel({ sessionId }).catch(() => {});
  }
  function fail(error: unknown) {
    if (signal.aborted) return;
    close(true);
    failed(error);
  }
  async function finish() {
    if (signal.aborted || finishing) return;
    finishing = true;
    clearTimeout(timer);
    if (!mic) {
      close(true);
      complete("", false);
      return;
    }
    change({ phase: "finishing" });
    try {
      await mic.flush();
      await queue;
      if (signal.aborted) return;
      const text = meterOnly ? "" : (await speech.finish({ sessionId })).text;
      if (signal.aborted) return;
      close(false);
      complete(text, heard);
    } catch (error) {
      fail(error);
    }
  }
  function audio(data: ArrayBuffer) {
    if (signal.aborted) return;
    const frame = new Uint8Array(data, 0, Math.min(data.byteLength, 300 * 32000 - bytes));
    if (!frame.length) return;
    bytes += frame.length;
    let peak = 0;
    const view = new DataView(data);
    for (let i = 0; i < frame.length; i += 2)
      peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    heard ||= peak > 100;
    change({
      seconds: Math.floor(bytes / 32000),
      levels: [...state.levels.slice(-35), Math.min(1, peak / 9000)],
    });
    if (!meterOnly) {
      const pcm = btoa(String.fromCharCode(...frame));
      queue = queue
        .then(async () => {
          if (!signal.aborted) await speech.push({ sessionId, seq: seq++, pcm });
        })
        .catch(fail);
    }
    if (bytes === 300 * 32000) void finish();
  }
  change({});
  void open({ signal, microphone: settings.microphone, audio, failed: fail })
    .then((capture) => {
      if (signal.aborted) return capture.close();
      mic = capture;
      // Waiting for the OS prompt must not consume the decoder watchdog.
      if (!meterOnly) {
        started = true;
        queue = speech
          .start({ sessionId, language: settings.language, words: vocabularyFor(settings, dir) })
          .then(() => {})
          .catch(fail);
      }
      change({ phase: "listening" });
      timer = setTimeout(() => void finish(), 300000);
    })
    .catch(fail);
  return { cancel: () => close(true), finish };
}
