import { type AppClient, ServiceError, type SpeechModel } from "@olivercode/contracts";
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

export function speechMock(): Speech {
  const listeners = new Set<Listener>();
  const params = new URLSearchParams(globalThis.location?.search);
  const scene = params.get("scene");
  const progress = scene === "micdl";
  let failure = params.get("failure");
  let model: SpeechModel = {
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
  if (failure === "speech_unsupported") model.state = "unsupported";
  // Tests act while recognition or a download is still going, on machines of any speed.
  const thinking = Number(params.get("speechMs")) || (params.has("slow") ? 650 : 0);
  let timer: ReturnType<typeof setInterval> | undefined;
  let session: string | undefined,
    seq = 0,
    heard = false;
  function change(state: SpeechModel["state"], received = 0, error?: SpeechModel["error"]) {
    model = { ...model, state, received, error };
    if (state !== "downloading") clearInterval(timer);
    for (const listener of listeners) listener({ type: "model", model });
  }
  function simulateDownload() {
    timer = setInterval(
      () => {
        if (failure === "offline" || failure === "damaged" || failure === "no_space") {
          change("missing", model.received, failure);
          failure = null;
          return;
        }
        const bytes = Math.min(model.bytes, (model.received ?? 0) + Math.ceil(model.bytes / 25));
        change(bytes === model.bytes ? "ready" : "downloading", bytes);
      },
      thinking / 10 || 160,
    );
  }
  if (progress && !params.has("still")) simulateDownload();
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async status() {
      return model;
    },
    async download() {
      if (model.state === "ready" || model.state === "downloading") return ok;
      change("downloading", model.received);
      simulateDownload();
      return ok;
    },
    async cancelDownload() {
      if (model.state === "downloading") change("missing", model.received);
      return ok;
    },
    async removeModel() {
      if (session) throw new ServiceError("speech_busy");
      change("missing");
      return ok;
    },
    async start({ sessionId }) {
      if (session) throw new ServiceError("speech_busy");
      if (model.state !== "ready") throw new ServiceError("model_missing");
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
      return { text: heard && failure !== "silence" ? w.demo : "" };
    },
    async cancel({ sessionId }) {
      if (session === sessionId) session = undefined;
      return ok;
    },
  };
}
