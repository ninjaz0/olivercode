import type { AppClient } from "@olivercode/contracts";
import { microphoneQueue } from "./VoiceDevices.ts";
import processor from "./VoiceProcessor.ts?worker&url";

export interface Capture {
  close(): void;
  flush(): Promise<void>;
}
export interface Input {
  signal: AbortSignal;
  microphone?: string;
  backups?: string[];
  audio(data: ArrayBuffer): void;
  failed(error: unknown): void;
}
export async function capture(shell: AppClient["shell"], input: Input): Promise<Capture> {
  const { signal, microphone, audio, failed } = input;
  const permission = await shell.microphone({ ask: true });
  signal.throwIfAborted();
  if (permission.state === "denied" || permission.state === "missing")
    throw new Error(permission.state);
  if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioWorkletNode)
    throw new Error("missing");
  const context = new AudioContext({ sampleRate: 16000 });
  let node: AudioWorkletNode | undefined;
  let stream: MediaStream | undefined;
  let ending = false;
  let closed = false;
  const drained = Promise.withResolvers<void>();
  const release = () => {
    ending = true;
    stream?.getTracks().forEach((track) => {
      track.stop();
    });
  };
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    release();
    drained.resolve();
    node?.port.close();
    node?.disconnect();
    if (context.state !== "closed") void context.close().catch(() => {});
  }
  signal.addEventListener("abort", close, { once: true });
  try {
    await Promise.all([context.audioWorklet.addModule(processor), context.resume()]);
    signal.throwIfAborted();
    const next = microphoneQueue(microphone, input.backups);
    let source: MediaStreamAudioSourceNode | undefined;
    async function connect() {
      const opened = await next(
        (c) => navigator.mediaDevices.getUserMedia(c),
        () => ending || signal.aborted,
      );
      if (ending || !node) {
        for (const track of opened.stream.getTracks()) track.stop();
        return;
      }
      stream = opened.stream;
      opened.track.onended = () => {
        if (ending) return;
        source?.disconnect();
        for (const track of opened.stream.getTracks()) track.stop();
        void connect().catch((reason) => {
          if (!ending) failed(reason);
        });
      };
      source = context.createMediaStreamSource(opened.stream);
      source.connect(node);
    }
    node = new AudioWorkletNode(context, "voice-pcm", {
      channelCountMode: "explicit",
      channelCount: 1,
    });
    node.onprocessorerror = () => failed(new Error("capture_failed"));
    node.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => {
      if (event.data === null) drained.resolve();
      else if (!signal.aborted) audio(event.data);
    };
    // Keep the graph running. The processor writes nothing to its output.
    node.connect(context.destination);
    await connect();
    return {
      close,
      async flush() {
        release();
        node?.port.postMessage("finish");
        const timeout = setTimeout(() => drained.reject(new Error("capture_failed")), 1500);
        try {
          await drained.promise;
        } finally {
          clearTimeout(timeout);
          close();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
