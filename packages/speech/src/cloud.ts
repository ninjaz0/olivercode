import {
  ServiceError,
  type SpeechLanguage,
  type SpeechProvider,
  voiceProviders,
} from "@olivercode/contracts";
import { wav } from "./audio.ts";

const endpoints = {
  openai: "https://api.openai.com/v1/audio/",
  xai: "https://api.grok.com/v1/",
  openrouter: "https://openrouter.ai/api/v1/audio/",
  elevenlabs: "https://api.elevenlabs.io/v1/",
} as const;
const route = { only: ["elevenlabs"], allow_fallbacks: false };
type Access = {
  provider: SpeechProvider;
  key: string;
  signal: AbortSignal;
  transport?: typeof fetch;
};
async function request(
  access: Access,
  path: string,
  data: FormData | object,
  kind: "text" | "audio",
) {
  const { provider, key, signal, transport = fetch } = access;
  const headers = new Headers();
  if (provider === "elevenlabs") headers.set("xi-api-key", key);
  else headers.set("Authorization", `Bearer ${key}`);
  if (!(data instanceof FormData)) headers.set("Content-Type", "application/json");
  const timeout = AbortSignal.timeout(45000);
  const stop = AbortSignal.any([timeout, signal]);
  const limit = kind === "audio" ? 8 * 1024 * 1024 : 512 * 1024;
  try {
    stop.throwIfAborted();
    const res = await transport(endpoints[provider] + path, {
      method: "POST",
      headers,
      body: data instanceof FormData ? data : JSON.stringify(data),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: stop,
    });
    const reader = res.body?.getReader();
    try {
      if (!res.ok || !reader || res.redirected)
        throw new ServiceError(
          [401, 403].includes(res.status)
            ? "voice_key"
            : res.status === 429
              ? "voice_quota"
              : "voice_remote",
        );
      if (Number(res.headers.get("content-length")) > limit) throw new ServiceError("voice_remote");
      const bytes: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new ServiceError("voice_remote");
        bytes.push(Buffer.from(value));
      }
      stop.throwIfAborted();
      if (!size) throw new ServiceError("voice_remote");
      const raw = Buffer.concat(bytes);
      if (kind === "audio") {
        if (
          !/^audio\//i.test(res.headers.get("content-type") ?? "") ||
          raw.includes(Buffer.from(key))
        )
          throw new ServiceError("voice_remote");
        return raw.toString("base64");
      }
      const result: unknown = JSON.parse(raw.toString("utf8"));
      if (
        !result ||
        typeof result !== "object" ||
        !("text" in result) ||
        typeof result.text !== "string" ||
        result.text.length > 50000 ||
        result.text.includes(key)
      )
        throw new ServiceError("voice_remote");
      return result.text.trim();
    } finally {
      await reader?.cancel().catch(() => {});
    }
  } catch (error) {
    if (signal.aborted) throw new ServiceError("cancelled");
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(timeout.aborted ? "voice_timeout" : "voice_remote");
  }
}

export function transcribe(
  access: Access,
  pcm: Buffer,
  language: SpeechLanguage,
  translate: boolean,
) {
  const { provider } = access;
  if (translate && provider !== "openai") throw new ServiceError("translation_unavailable");
  const audio = wav(pcm);
  const model = voiceProviders[provider].recognition;
  if (provider === "openrouter")
    return request(
      access,
      "transcriptions",
      {
        model,
        provider: route,
        input_audio: { data: audio.toString("base64"), format: "wav" },
        ...(language === "auto" ? {} : { language }),
      },
      "text",
    );
  const body = new FormData();
  body.append(provider === "elevenlabs" ? "model_id" : "model", translate ? "whisper-1" : model);
  if (language !== "auto" && !translate)
    body.append(
      provider === "openai"
        ? "languages[]"
        : provider === "elevenlabs"
          ? "language_code"
          : "language",
      language,
    );
  // xAI reads the options before the audio, so the file has to come last.
  body.append("file", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "speech.wav");
  const path =
    provider === "elevenlabs"
      ? "speech-to-text"
      : provider === "xai"
        ? "stt"
        : translate
          ? "translations"
          : "transcriptions";
  return request(access, path, body, "text");
}

export function narrate(access: Access, text: string, language: "zh" | "en", voice: string) {
  const { provider } = access;
  const { speech: model, voices } = voiceProviders[provider];
  const id = voices.find((v) => v[0] === voice)?.[0] ?? voices[0][0];
  if (provider === "xai") return request(access, "tts", { text, voice_id: id, language }, "audio");
  if (provider === "elevenlabs")
    return request(
      access,
      `text-to-speech/${id}?output_format=mp3_44100_128`,
      { text, model_id: model, language_code: language },
      "audio",
    );
  return request(
    access,
    "speech",
    {
      input: text,
      model,
      voice: id,
      response_format: "mp3",
      ...(provider === "openrouter"
        ? { provider: { ...route, options: { elevenlabs: { language_code: language } } } }
        : { instructions: language === "zh" ? "Speak in Mandarin Chinese." : "Speak in English." }),
    },
    "audio",
  );
}
