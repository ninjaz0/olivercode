// Speaking instead of typing. Sound is recognised on this computer and never saved or sent out.
import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

export const SpeechLanguage = z.enum(["auto", "zh", "en"]);
export type SpeechLanguage = z.infer<typeof SpeechLanguage>;
export const SpeechModel = z.object({
  // unsupported: this computer cannot run it. broken: files are there but damaged.
  state: z.enum(["missing", "downloading", "ready", "broken", "unsupported"]),
  name: z.string(),
  bytes: time,
  received: time.optional(),
  // Where it comes from and on what terms, shown before downloading.
  source: z.url(),
  provider: z.enum(["modelscope", "huggingface"]).optional(),
  original: z.url().optional(),
  author: z.string().optional(),
  converter: z.string().optional(),
  vad: z.object({ name: z.string(), source: z.url(), license: z.url() }).optional(),
  license: z.object({ name: z.string(), url: z.url() }),
  error: z.enum(["offline", "no_space", "damaged", "failed"]).optional(),
});
export type SpeechModel = z.infer<typeof SpeechModel>;
const session = { sessionId: id };
export const SpeechApi = {
  methods: {
    status: { input: none, output: SpeechModel },
    // Resolves once it has started. Progress arrives as events, and a cut-off download resumes.
    download: { input: none, output: done },
    cancelDownload: { input: none, output: done },
    removeModel: { input: none, output: done },
    // One recording at a time. A second one is refused with "speech_busy".
    start: {
      input: z.strictObject({ ...session, language: SpeechLanguage, words: z.array(id).max(500) }),
      output: done,
    },
    // Little-endian 16-bit mono at 16 kHz, in order, at most one second each.
    push: {
      input: z.strictObject({ ...session, seq: time, pcm: z.base64().max(43000) }),
      output: done,
    },
    finish: { input: z.strictObject(session), output: z.object({ text: z.string() }) },
    cancel: { input: z.strictObject(session), output: done },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("model"), model: SpeechModel }),
    // Everything recognised so far, for long recordings.
    z.object({ type: z.literal("partial"), ...session, text: z.string() }),
  ]),
} satisfies ServiceDef;
