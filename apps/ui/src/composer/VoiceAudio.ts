import { useLayoutEffect, useRef, useState } from "react";
import { useToast } from "../kit/overlay.tsx";
import { voiceText as w } from "../pages/settings/voice/text.ts";

export function audioBytes(base64: string) {
  const binary = atob(base64),
    bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
function sample(context: AudioContext, frames: ArrayBuffer[]) {
  const data = context.createBuffer(
    1,
    frames.reduce((n, b) => n + b.byteLength / 2, 0),
    16000,
  );
  const channel = data.getChannelData(0);
  let cursor = 0;
  for (const frame of frames)
    for (const value of new Int16Array(frame)) channel[cursor++] = value / 32768;
  return data;
}
let stopPreview: (() => void) | undefined;
export function usePreview() {
  const toast = useToast();
  const context = useRef<AudioContext | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  useLayoutEffect(() => {
    const clear = () => {
      void context.current?.close().catch(() => {});
      context.current = undefined;
      if (stopPreview === clear) stopPreview = undefined;
      setPlaying(false);
    };
    const stop = () => {
      if (document.hidden) clear();
    };
    document.addEventListener("visibilitychange", stop);
    onStop.current = clear;
    return () => {
      clear();
      document.removeEventListener("visibilitychange", stop);
    };
  }, []);
  const onStop = useRef(() => {});
  async function play(get: () => Promise<string> | ArrayBuffer[]) {
    if (context.current) {
      onStop.current();
      return;
    }
    stopPreview?.();
    stopPreview = onStop.current;
    try {
      const ctx = new AudioContext();
      context.current = ctx;
      setPlaying(true);
      await ctx.resume();
      if (context.current !== ctx) return;
      const input = await get();
      if (context.current !== ctx) return;
      const data =
        typeof input === "string"
          ? await ctx.decodeAudioData(audioBytes(input))
          : sample(ctx, input);
      if (context.current !== ctx) return;
      const node = ctx.createBufferSource();
      node.buffer = data;
      node.connect(ctx.destination);
      node.onended = () => {
        if (context.current === ctx) onStop.current();
      };
      node.start();
    } catch {
      if (stopPreview === onStop.current) {
        onStop.current();
        toast(w.clipFailed);
      }
    }
  }
  return { playing, play, stop: () => onStop.current() };
}
