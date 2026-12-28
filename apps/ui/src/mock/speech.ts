import {
  type AppClient,
  type AppSettings,
  type Recording,
  ServiceError,
  type SpeechModel,
  type SpeechProvider,
  type VoiceModel,
} from "@olivercode/contracts";
import type { Capture, Input } from "../composer/VoiceCapture.ts";
import { voiceText as w } from "../pages/settings/voice/text.ts";

const ok = { ok: true } as const;
type Speech = AppClient["speech"];
type Listener = Parameters<Speech["subscribe"]>[0];

// Browser demos use a simulated meter. They never touch navigator.mediaDevices.
export async function demoCapture({ signal, audio }: Input): Promise<Capture> {
  let tick = 0;
  const timer = setInterval(() => {
    const frame = new Int16Array(3200);
    frame[0] = Math.round(5000 + 4000 * Math.sin(++tick * 1.7));
    audio(frame.buffer);
  }, 200);
  const close = () => clearInterval(timer);
  signal.addEventListener("abort", close, { once: true });
  return {
    close,
    async flush() {
      close();
    },
  };
}

export function speechMock(settings?: () => AppSettings["voice"]): Speech {
  const listeners = new Set<Listener>();
  const params = new URLSearchParams(globalThis.location?.search);
  const scene = params.get("scene");
  const progress = scene === "micdl";
  let failure = params.get("failure");
  const initial: SpeechModel = {
    id: "int8",
    name: "SenseVoiceSmall INT8",
    bytes: 239549735,
    provider: "modelscope",
    author: "阿里巴巴集团 FunAudioLLM / FunASR",
    converter: "sherpa-onnx / csukuangfj",
    original: "https://modelscope.cn/models/iic/SenseVoiceSmall",
    source: "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
    license: {
      name: "FunASR 1.1",
      url: "https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md",
    },
    vad: {
      name: "Silero VAD",
      source: "https://github.com/snakers4/silero-vad",
      license:
        "https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE",
    },
    state: progress
      ? "downloading"
      : scene === "micget" || (scene === "s_voice" && !params.has("ready"))
        ? "missing"
        : "ready",
    received: progress ? Math.ceil(239549735 * 0.38) : 0,
  };

  // Tests act while recognition or a download is still going, on machines of any speed.
  const thinking = Number(params.get("speechMs")) || (params.has("slow") ? 650 : 0);
  const models: Record<VoiceModel, SpeechModel> = {
    int8: initial,
    fp32: {
      ...initial,
      id: "fp32",
      name: "SenseVoiceSmall FP32",
      state: "missing",
      bytes: 937933072,
      received: 0,
    },
    melo: {
      ...initial,
      id: "melo",
      name: "MeloTTS 中文 / 英语 INT8",
      state: "missing",
      bytes: 60421291,
      received: 0,
      vad: undefined,
      author: "MyShell.ai",
      original: "https://huggingface.co/myshell-ai/MeloTTS-Chinese",
      source: "https://huggingface.co/csukuangfj/vits-melo-tts-zh_en",
      provider: "huggingface",
      license: {
        name: "MIT",
        url: "https://huggingface.co/csukuangfj/vits-melo-tts-zh_en/blob/main/LICENSE",
      },
    },
  };
  if (failure === "speech_unsupported")
    for (const model of Object.values(models)) model.state = "unsupported";
  const selected = () => settings?.().model ?? "int8";
  const keys = new Set<SpeechProvider>();
  const timers = new Map<VoiceModel, ReturnType<typeof setInterval>>();
  const clips: Recording[] = [];
  let session: string | undefined,
    seq = 0,
    heard = false,
    save = false;
  function change(id: VoiceModel, patch: Partial<SpeechModel>) {
    const model = { ...models[id], ...patch };
    models[id] = model;
    if (model.state !== "downloading") {
      clearInterval(timers.get(id));
      timers.delete(id);
    }
    for (const listener of listeners) listener({ type: "model", model });
  }
  function simulateDownload(id: VoiceModel) {
    timers.set(
      id,
      setInterval(
        () => {
          const model = models[id];
          if (failure === "offline" || failure === "damaged" || failure === "no_space") {
            change(id, { state: "missing", error: failure });
            failure = null;
            return;
          }
          const received = Math.min(
            model.bytes,
            (model.received ?? 0) + Math.ceil(model.bytes / 25),
          );
          change(id, { state: received === model.bytes ? "ready" : "downloading", received });
        },
        thinking / 10 || 160,
      ),
    );
  }
  if (progress && !params.has("still")) simulateDownload("int8");
  // A silent 100 ms WAV. The browser demo never retains a key or contacts a provider.
  const sample = {
    audio: `UklGRqQMAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YYAMAAAA${"A".repeat(4266)}==`,
  };
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async status({ model = selected() }) {
      return models[model];
    },
    async download({ model = selected() }) {
      if (!["downloading", "ready"].includes(models[model].state)) {
        change(model, { state: "downloading", error: undefined });
        simulateDownload(model);
      }
      return ok;
    },
    async cancelDownload({ model = selected() }) {
      if (models[model].state === "downloading") change(model, { state: "missing" });
      return ok;
    },
    async removeModel({ model = selected() }) {
      if (session) throw new ServiceError("speech_busy");
      change(model, { state: "missing", loaded: false, received: 0 });
      return ok;
    },
    async preload({ model = selected() }) {
      change(model, { loaded: true });
      return ok;
    },
    async unload({ model = selected() }) {
      change(model, { loaded: false });
      return ok;
    },
    async importModel({ model = selected() }) {
      change(model, { state: "ready", provider: "local", error: undefined });
      return ok;
    },
    async keyStatus({ provider }) {
      return { saved: keys.has(provider) };
    },
    async setKey({ provider }) {
      keys.add(provider);
      return ok;
    },
    async deleteKey({ provider }) {
      keys.delete(provider);
      return ok;
    },
    async prepareOnline({ provider }) {
      if (!keys.has(provider)) throw new ServiceError("voice_key");
      return ok;
    },
    async recordings() {
      if (!settings?.().keepAudio) clips.length = 0;
      return [...clips];
    },
    async erase({ clipId }) {
      const index = clips.findIndex((c) => c.clipId === clipId);
      if (index >= 0) clips.splice(index, 1);
      return ok;
    },
    async listen() {
      return sample;
    },
    async saveCopy() {
      return ok;
    },
    async attach({ clipId }) {
      return { path: `/demo/${clipId}.wav` };
    },
    async synthesize() {
      return sample;
    },
    async cancelSynthesis() {
      return ok;
    },
    async start({ sessionId, destination, trial }) {
      save = !!settings?.().keepAudio && !trial;
      if (session) throw new ServiceError("speech_busy");
      if ((!destination || destination === "local") && models[selected()].state !== "ready")
        throw new ServiceError("model_missing");
      session = sessionId;
      seq = 0;
      heard = false;
      return ok;
    },
    async push({ sessionId, pcm, seq: index }) {
      if (session !== sessionId || index !== seq) throw new ServiceError("invalid_audio");
      seq++;
      heard ||= Array.from(atob(pcm)).some((c) => c.charCodeAt(0) !== 0);
      if (heard && seq % 4 === 0)
        for (const listener of listeners)
          listener({ type: "partial", sessionId, text: w.demo.slice(0, seq) });
      return ok;
    },
    async finish({ sessionId }) {
      if (thinking) await new Promise((resolve) => setTimeout(resolve, thinking));
      if (session !== sessionId) throw new ServiceError("speech_inactive");
      session = undefined;
      if (failure === "speech_failed") throw new ServiceError(failure);
      const recording = save
        ? { clipId: crypto.randomUUID(), created: Date.now(), seconds: seq / 5 }
        : undefined;
      if (recording) {
        clips.unshift(recording);
        clips.splice(20);
      }
      return { recording, text: heard && failure !== "silence" ? w.demo : "" };
    },
    async cancel({ sessionId }) {
      if (session === sessionId) session = undefined;
      return ok;
    },
  };
}
