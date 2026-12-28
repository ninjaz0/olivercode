import type { AppClient, AppSettings } from "@olivercode/contracts";
import { audioBytes } from "../../composer/VoiceAudio.ts";
import { setReading } from "./ReadAloudActive.ts";
import { audioCache } from "./ReadAloudCache.ts";
import { phrases } from "./ReadAloudText.ts";
import { allowedVoice, speeds } from "./ReadAloudVoices.ts";
export type Playing = { progress: number; speed: number; paused: boolean; waiting: boolean };
type Options = {
  body: string;
  from: number;
  preferences: AppSettings["voice"];
  system?: SpeechSynthesisVoice;
  speech: AppClient["speech"];
  mark: (at: number, length: number, force?: boolean) => void;
  update: (state: Playing) => void;
  end: (error?: unknown) => void;
};
let stopCurrent: (() => void) | undefined;
export function playText(o: Options) {
  stopCurrent?.();
  const { speech, preferences: p, body } = o;
  const source = p.narration,
    language = p.readLanguage,
    voice = p.onlineVoice;
  let speed = p.rate,
    paused = false,
    waiting = false,
    offset = o.from,
    boundary = 0,
    length = 1;
  let chunks = phrases(body.slice(offset)),
    index = 0,
    generation = 0;
  let sessionId: string | undefined,
    ctx: AudioContext | undefined,
    node: AudioBufferSourceNode | undefined,
    utterance: SpeechSynthesisUtterance | undefined;
  function update() {
    o.update({ progress: (offset + boundary) / body.length, speed, paused, waiting });
  }
  function cancel() {
    generation++;
    if (sessionId) void speech.cancelSynthesis({ sessionId }).catch(() => {});
    sessionId = undefined;
    if (utterance) {
      utterance = undefined;
      speechSynthesis.cancel();
    }
    if (node) {
      node.onended = null;
      node.stop();
      node.disconnect();
      node = undefined;
    }
  }
  function stop(error?: unknown) {
    if (stopCurrent !== stop) return;
    stopCurrent = undefined;
    setReading(false);
    cancel();
    if (paused && source === "system") speechSynthesis.resume();
    void ctx?.close().catch(() => {});
    o.end(error);
  }
  function say() {
    const chunk = chunks[index];
    if (!chunk) return stop();
    const before = ++generation,
      start = boundary;
    const current = () => stopCurrent === stop && before === generation;
    function next() {
      if (!current()) return;
      node = undefined;
      utterance = undefined;
      offset += chunk?.length ?? 0;
      boundary = 0;
      index++;
      say();
    }
    function fail(error: unknown) {
      if (current()) stop(error);
    }
    waiting = source !== "system";
    length = chunk.length - boundary;
    update();
    try {
      if (source === "system") {
        const local = speechSynthesis
          .getVoices()
          .find((v) => allowedVoice(v, language) && v.voiceURI === o.system?.voiceURI);
        if (!local) throw new Error("voice_missing");
        const piece = new SpeechSynthesisUtterance(chunk.slice(start));
        utterance = piece;
        piece.voice = local;
        piece.lang = local.lang;
        piece.rate = speed;
        piece.onboundary = (e) => {
          if (!current() || paused || e.charIndex < 0 || start + e.charIndex >= chunk.length)
            return;
          boundary = start + e.charIndex;
          length = e.charLength || ((chunk.codePointAt(boundary) ?? 0) > 65535 ? 2 : 1);
          o.mark(offset + boundary, length);
          update();
        };
        piece.onerror = fail;
        piece.onend = next;
        o.mark(offset + boundary, length);
        speechSynthesis.speak(piece);
        return;
      }
      ctx ??= new AudioContext();
      const context = ctx;
      const key = JSON.stringify([source, language, voice, chunk]);
      async function render() {
        if (!paused) await context.resume();
        if (!current() || !chunk || source === "system") return;
        let data = audioCache.get(key);
        if (!data) {
          sessionId = crypto.randomUUID();
          const result = await speech.synthesize({
            sessionId,
            source,
            text: chunk,
            language,
            voice,
          });
          if (!current()) return;
          sessionId = undefined;
          data = audioBytes(result.audio);
        }
        const buffer = await context.decodeAudioData(data.slice(0));
        if (!current()) return;
        audioCache.put(key, data);
        node = context.createBufferSource();
        node.buffer = buffer;
        node.playbackRate.value = speed;
        node.connect(context.destination);
        node.onended = next;
        node.start();
        waiting = false;
        o.mark(offset, chunk.length);
        update();
      }
      void render().catch(fail);
    } catch (error) {
      fail(error);
    }
  }
  function seek(at: number) {
    if (stopCurrent !== stop) return;
    cancel();
    offset = at;
    chunks = phrases(body.slice(at));
    index = boundary = 0;
    if (paused && source === "system") speechSynthesis.resume();
    paused = false;
    say();
  }
  stopCurrent = stop;
  setReading(true);
  const controls = {
    stop: () => stop(),
    seek,
    follow: () => o.mark(offset + boundary, length, true),
    pause() {
      paused = !paused;
      if (source === "system") {
        if (paused) speechSynthesis.pause();
        else speechSynthesis.resume();
      } else if (ctx) void (paused ? ctx.suspend() : ctx.resume()).catch(stop);
      update();
    },
    faster() {
      speed = speeds.find((n) => n > speed) ?? 1;
      if (source === "system") {
        cancel();
        say();
        if (paused) speechSynthesis.pause();
      } else {
        if (node) node.playbackRate.value = speed;
        update();
      }
    },
  };
  queueMicrotask(() => {
    if (stopCurrent === stop) say();
  });
  return controls;
}
