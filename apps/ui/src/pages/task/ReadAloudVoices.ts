import { useSyncExternalStore } from "react";

export const speeds = [1, 1.25, 1.5];
export function localChinese(voice: SpeechSynthesisVoice) {
  return voice.localService === true && /^(?:zh|cmn|yue)(?:[-_]|$)/i.test(voice.lang);
}
export function allowedVoice(voice: SpeechSynthesisVoice, language: "en" | "zh") {
  return language === "zh"
    ? localChinese(voice)
    : voice.localService === true && /^en(?:[-_]|$)/i.test(voice.lang);
}
const listeners = new Set<() => void>();
let voices: SpeechSynthesisVoice[] = [];
function refresh() {
  try {
    voices = globalThis.speechSynthesis?.getVoices().filter((v) => v.localService === true) ?? [];
  } catch {
    voices = [];
  }
  for (const update of listeners) update();
}
function subscribe(update: () => void) {
  listeners.add(update);
  if (listeners.size === 1) {
    globalThis.speechSynthesis?.addEventListener("voiceschanged", refresh);
    refresh();
  }
  return () => {
    listeners.delete(update);
    if (!listeners.size) globalThis.speechSynthesis?.removeEventListener("voiceschanged", refresh);
  };
}
export function useLocalVoices(language: "en" | "zh" = "zh") {
  return useSyncExternalStore(subscribe, () => voices).filter((v) => allowedVoice(v, language));
}
