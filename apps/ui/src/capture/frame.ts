import { ServiceError } from "@olivercode/contracts";
import { imageLimit } from "../composer/limits.ts";

export function doubleTap(key: string) {
  let down = false;
  let released = -Infinity;
  const reset = () => {
    down = false;
    released = -Infinity;
  };
  return {
    reset,
    press(
      e: Pick<
        KeyboardEvent,
        | "type"
        | "key"
        | "isComposing"
        | "repeat"
        | "timeStamp"
        | "metaKey"
        | "ctrlKey"
        | "shiftKey"
        | "altKey"
      >,
    ) {
      if (
        e.key !== key ||
        e.repeat ||
        e.isComposing ||
        [e.metaKey, e.ctrlKey, e.shiftKey, e.altKey].filter(Boolean).length > 1
      ) {
        reset();
        return false;
      }
      if (e.type === "keydown") {
        down = true;
        return false;
      }
      if (!down) return false;
      down = false;
      const twice = e.timeStamp - released <= 430;
      released = twice ? -Infinity : e.timeStamp;
      return twice;
    },
  };
}

export function encode(canvas: HTMLCanvasElement) {
  const data = canvas.toDataURL("image/png").split(",")[1];
  if (!data) throw new Error();
  if (data.length * 0.75 > imageLimit) throw new ServiceError("capture_large");
  return data;
}

export async function oneFrame(signal: AbortSignal) {
  const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  let video: HTMLVideoElement | undefined;
  const stop = () => {
    for (const track of media.getTracks()) track.stop();
    if (video) video.srcObject = null;
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    video = document.createElement("video");
    video.muted = true;
    video.srcObject = media;
    await video.play();
    signal.throwIfAborted();
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!w || !h) throw new Error();
    const scale = Math.min(1, 3200 / Math.max(w, h), Math.sqrt(5500000 / (w * h)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error();
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return encode(canvas);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
