import type { AppClient, AppSettings, Recording } from "@olivercode/contracts";
import { pathKey } from "../pages/settings/operations.ts";
import type { Capture, Input } from "./VoiceCapture.ts";

export type State = {
  phase: "preparing" | "listening" | "finishing" | "formatting";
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
  taskId?: string;
  trial?: boolean;
  preview?: (frames: ArrayBuffer[]) => void;
  format?: (text: string) => Promise<string | undefined>;
  timeout?: number;
  open: (input: Input) => Promise<Capture>;
  update: (state: State) => void;
  complete: (
    text: string,
    heard: boolean,
    original?: string,
    clip?: Recording,
    notSaved?: boolean,
  ) => void;
  failed: (error: unknown) => void;
}) {
  const { speech, settings, dir, meterOnly, open, update, complete, failed } = options;
  const frames: ArrayBuffer[] = [];
  const limit = (meterOnly ? 10 : 300) * 32000;
  const skip = Promise.withResolvers<undefined>();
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
    skip.resolve(undefined);
    frames.length = 0;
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
      const result = meterOnly ? { text: "" } : await speech.finish({ sessionId });
      if (signal.aborted) return;
      if (meterOnly) options.preview?.([...frames]);
      let text = result.text;
      if (text && options.format) {
        change({ phase: "formatting", partial: text });
        timer = setTimeout(() => skip.resolve(undefined), options.timeout ?? 8000);
        text =
          (await Promise.race([
            Promise.resolve()
              .then(() => options.format?.(result.text))
              .catch(() => undefined),
            skip.promise,
          ])) || result.text;
      }
      if (signal.aborted) return;
      close(false);
      complete(
        text,
        heard,
        text !== result.text ? result.text : undefined,
        result.recording,
        result.notSaved,
      );
    } catch (error) {
      fail(error);
    }
  }
  function audio(data: ArrayBuffer) {
    if (signal.aborted) return;
    const frame = new Uint8Array(data, 0, Math.min(data.byteLength, limit - bytes));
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
    if (meterOnly && options.preview) frames.push(frame.slice().buffer);
    if (!meterOnly) {
      const pcm = btoa(String.fromCharCode(...frame));
      queue = queue
        .then(async () => {
          if (!signal.aborted) await speech.push({ sessionId, seq: seq++, pcm });
        })
        .catch(fail);
    }
    if (bytes === limit) void finish();
  }
  change({});
  async function prepare() {
    if (!meterOnly && settings.destination !== "local") {
      await speech.prepareOnline({ provider: settings.destination });
      signal.throwIfAborted();
    }
    return open({
      signal,
      microphone: settings.microphone,
      backups: settings.backupMicrophones,
      audio,
      failed: fail,
    });
  }
  void prepare()
    .then((capture) => {
      if (signal.aborted) return capture.close();
      mic = capture;
      // Waiting for the OS prompt must not consume the decoder watchdog.
      if (!meterOnly) {
        started = true;
        queue = speech
          .start({
            sessionId,
            taskId: options.taskId,
            trial: options.trial,
            destination: settings.destination,
            language: settings.language,
            words: vocabularyFor(settings, dir),
          })
          .then(() => {})
          .catch(fail);
      }
      change({ phase: "listening" });
      timer = setTimeout(() => void finish(), limit / 32);
    })
    .catch(fail);
  return { cancel: () => close(true), finish, skip: () => skip.resolve(undefined) };
}
