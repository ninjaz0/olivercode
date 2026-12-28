import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export const SpeechLanguage = z.enum(["auto", "zh", "en"]);
export type SpeechLanguage = z.infer<typeof SpeechLanguage>;
export const SpeechProvider = z.enum(["openai", "xai", "openrouter", "elevenlabs"]);
export type SpeechProvider = z.infer<typeof SpeechProvider>;
export const DictationModel = z.enum(["int8", "fp32"]);
export const VoiceModel = DictationModel.or(z.literal("melo"));
export type VoiceModel = z.infer<typeof VoiceModel>;
export const SpeechModel = z.object({
  id: VoiceModel.optional(),
  loaded: z.boolean().optional(),
  state: z.enum(["missing", "downloading", "ready", "broken", "unsupported"]),
  name: z.string(),
  bytes: time,
  received: time.optional(),
  source: z.url(),
  provider: z.enum(["modelscope", "huggingface", "local"]).optional(),
  original: z.url().optional(),
  author: z.string().optional(),
  converter: z.string().optional(),
  vad: z.object({ name: z.string(), source: z.url(), license: z.url() }).optional(),
  license: z.object({ name: z.string(), url: z.url() }),
  error: z.enum(["offline", "no_space", "damaged", "failed"]).optional(),
});
export type SpeechModel = z.infer<typeof SpeechModel>;
const session = { sessionId: id };
const model = z.strictObject({ model: VoiceModel.optional() });
const clip = z.strictObject({ clipId: z.uuid() });
export const Recording = clip.extend({ created: time, seconds: z.number().min(0).max(300) });
export type Recording = z.infer<typeof Recording>;
const audio = z.object({ audio: z.base64().min(1).max(14_000_000) });
const keyStatus = z.object({ saved: z.boolean() });
// These methods are intercepted in the main process before any worker IPC.
export const voiceProviders = {
  openai: {
    name: "OpenAI",
    recognition: "gpt-transcribe",
    speech: "gpt-4o-mini-tts",
    voices: [
      ["marin", "Marin"],
      ["cedar", "Cedar"],
    ],
  },
  xai: {
    name: "xAI",
    recognition: "grok-voice-transcribe-2.0",
    speech: "Grok Voice",
    voices: [
      ["eve", "Eve"],
      ["ara", "Ara"],
    ],
  },
  openrouter: {
    name: "OpenRouter → ElevenLabs",
    recognition: "elevenlabs/scribe-v2",
    speech: "elevenlabs/eleven-v3",
    voices: [
      ["george", "George"],
      ["alice", "Alice"],
    ],
  },
  elevenlabs: {
    name: "ElevenLabs",
    recognition: "scribe_v2",
    speech: "eleven_multilingual_v2",
    voices: [
      ["JBFqnCBsd6RMkjVDRZzb", "George"],
      ["Xb7hH8MSUJpSbSDYk0k2", "Alice"],
    ],
  },
} as const;
export const MainSpeechMethods = {
  prepareOnline: { input: z.strictObject({ provider: SpeechProvider }), output: done },
  keyStatus: { input: z.strictObject({ provider: SpeechProvider }), output: keyStatus },
  setKey: {
    input: z.strictObject({
      provider: SpeechProvider,
      secret: z
        .string()
        .trim()
        .regex(/^[!-~]{1,4096}$/),
    }),
    output: done,
  },
  deleteKey: { input: z.strictObject({ provider: SpeechProvider }), output: done },
  importModel: { input: model, output: done },
  recordings: { input: none, output: z.array(Recording) },
  listen: { input: clip, output: audio },
  attach: { input: clip, output: z.object({ path: id }) },
  erase: { input: clip, output: done },
  saveCopy: { input: clip, output: done },
};
export const SpeechApi = {
  methods: {
    ...MainSpeechMethods,
    status: { input: model, output: SpeechModel },
    download: { input: model, output: done },
    cancelDownload: { input: model, output: done },
    removeModel: { input: model, output: done },
    preload: { input: model, output: done },
    unload: { input: model, output: done },
    synthesize: {
      input: z.strictObject({
        ...session,
        text: id.max(500),
        source: SpeechProvider.or(z.literal("melo")),
        language: z.enum(["zh", "en"]),
        voice: z.string().max(60),
      }),
      output: audio,
    },
    cancelSynthesis: { input: z.strictObject(session), output: done },
    start: {
      input: z.strictObject({
        ...session,
        language: SpeechLanguage,
        words: z.array(id.max(40)).max(500),
        taskId: id.max(256).optional(),
        destination: SpeechProvider.or(z.literal("local")).optional(),
        trial: z.boolean().optional(),
      }),
      output: done,
    },
    // Little-endian 16-bit mono at 16 kHz, in order, at most one second each.
    push: {
      input: z.strictObject({ ...session, seq: time, pcm: z.base64().max(43000) }),
      output: done,
    },
    finish: {
      input: z.strictObject(session),
      output: z.object({
        text: z.string(),
        recording: Recording.optional(),
        notSaved: z.boolean().optional(),
        regions: z
          .array(z.tuple([time, time]))
          .max(2000)
          .optional(),
      }),
    },
    cancel: { input: z.strictObject(session), output: done },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("model"), model: SpeechModel }),
    z.object({ type: z.literal("partial"), ...session, text: z.string() }),
  ]),
} satisfies ServiceDef;
