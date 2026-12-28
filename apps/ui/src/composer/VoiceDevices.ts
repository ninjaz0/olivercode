// Keep one cursor for the whole recording, including a mid-sentence unplug.
export function microphoneQueue(primary?: string, alternatives: string[] = []) {
  const queue = [...new Set([primary, ...alternatives, undefined])];
  return async (
    capture: (input: MediaStreamConstraints) => Promise<MediaStream>,
    ended: () => boolean,
  ) => {
    let error: unknown = new Error("unplugged");
    while (queue.length) {
      if (ended()) throw new Error("cancelled");
      const device = queue.shift();
      try {
        const stream = await capture({
          video: false,
          audio: { channelCount: 1, ...(device ? { deviceId: { exact: device } } : {}) },
        });
        const track = stream.getAudioTracks()[0];
        if (ended() || !track || track.readyState === "ended") {
          for (const item of stream.getTracks()) item.stop();
          if (ended()) throw new Error("cancelled");
          error = new Error("unplugged");
          continue;
        }
        return { stream, track };
      } catch (reason) {
        if (
          !(reason instanceof Error) ||
          !["NotFoundError", "NotReadableError", "OverconstrainedError", "AbortError"].includes(
            reason.name,
          )
        )
          throw reason;
        error = reason;
      }
    }
    throw error;
  };
}
