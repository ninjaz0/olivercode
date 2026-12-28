import { createRequire } from "node:module";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { wav } from "./audio.ts";
import type { Request } from "./process.ts";
import { vocabulary } from "./words.ts";

// Keep IPC responsive even if a native call stalls while the engine is exiting.
if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
  process.on("message", (message) => worker.postMessage(message));
  worker.on("message", (text: string) => process.send?.(text));
  worker.once("error", () => process.exit(1));
  worker.once("exit", () => process.exit(1));
} else {
  const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as Native;
  let reader: InstanceType<Native["OfflineTts"]> | undefined;
  let recognizer: Recognizer | undefined;
  let session: ReturnType<typeof recording> | undefined;
  parentPort?.on("message", (message: Request) => {
    if (message.type === "synthesize" || message.type === "warmReader") {
      reader ??= new sherpa.OfflineTts({
        model: {
          vits: {
            model: "melo-model.int8.onnx",
            lexicon: "melo-lexicon.txt",
            tokens: "melo-tokens.txt",
          },
          provider: "cpu",
          numThreads: 2,
          debug: 0,
        },
        ruleFsts: "melo-number.fst",
        maxNumSentences: 1,
      });
      if (message.type === "warmReader") return parentPort?.postMessage("");
      const { samples, sampleRate } = reader.generate({
        text: message.text,
        sid: 0,
        speed: 1,
        enableExternalBuffer: false,
      });
      const pcm = Buffer.alloc(samples.length * 2);
      samples.forEach((n, i) => {
        pcm.writeInt16LE(Math.round(32767 * Math.min(1, Math.max(-1, n))), i * 2);
      });
      parentPort?.postMessage(wav(pcm, sampleRate).toString("base64"));
    } else if (message.type === "start") {
      // The process cwd is the model directory. Only ASCII leaf names cross
      // the native API, including on Windows with a non-ASCII profile path.
      if (message.model !== "detect")
        recognizer ??= new sherpa.OfflineRecognizer({
          featConfig: { sampleRate: 16000, featureDim: 80 },
          modelConfig: {
            senseVoice: {
              model: message.model === "fp32" ? "model.onnx" : "model.int8.onnx",
              language: message.language,
              useInverseTextNormalization: 1,
            },
            tokens: "tokens.txt",
            numThreads: 2,
            provider: "cpu",
            debug: 0,
          },
        });
      session = recording(
        sherpa,
        recognizer,
        vocabulary(message.words, message.dropFillers),
        message.filterPauses !== false,
      );
      parentPort?.postMessage("");
    } else if (!session) throw new Error("speech_inactive");
    else if (message.type === "push") parentPort?.postMessage(session.push(message.pcm));
    else {
      const text = session.finish();
      session = undefined;
      parentPort?.postMessage(text);
    }
  });
}

interface Stream {
  acceptWaveform(data: { sampleRate: number; samples: Float32Array }): void;
}
interface Recognizer {
  createStream(): Stream;
  decode(stream: Stream): void;
  getResult(stream: Stream): { event: string; text: string };
}
interface Native {
  OfflineTts: new (
    config: object,
  ) => {
    generate(input: { text: string; sid: number; speed: number; enableExternalBuffer: false }): {
      samples: Float32Array;
      sampleRate: number;
    };
  };
  OfflineRecognizer: new (config: object) => Recognizer;
  Vad: new (
    config: object,
    seconds: number,
  ) => {
    acceptWaveform(samples: Float32Array): void;
    isDetected(): boolean;
    isEmpty(): boolean;
    front(externalBuffer: boolean): { start: number; samples: Float32Array };
    pop(): void;
    flush(): void;
    reset(): void;
  };
}

function recording(
  sherpa: Native,
  recognizer: Recognizer | undefined,
  tidy: (text: string) => string,
  filter: boolean,
) {
  const regions: [number, number][] = [];
  let base = 0;
  const sampleRate = 16000;
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model: "vad.onnx",
        threshold: 0.55,
        minSilenceDuration: filter ? 0.5 : 1.8,
        minSpeechDuration: 0.22,
        windowSize: 512,
        maxSpeechDuration: 10,
      },
      sampleRate,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    20,
  );
  let final = "",
    partial = "";
  let window = new Float32Array(512);
  let used = 0;
  const frames: Float32Array[] = [];
  let total = 0;
  function history() {
    const samples = new Float32Array(frames.length * 512);
    for (const [index, frame] of frames.entries()) samples.set(frame, index * 512);
    return samples;
  }
  function decode(samples: Float32Array) {
    if (!recognizer || samples.length < 3200 || !samples.some((x) => Math.abs(x) > 0.003))
      return final;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate, samples });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    if (result.event !== "<|Speech|>") return final;
    const text = tidy(result.text);
    const space = /[a-z0-9.!?]$/i.test(final) && /^[a-z0-9]/i.test(text);
    return final + (space ? " " : "") + text;
  }
  function commit() {
    while (!vad.isEmpty()) {
      // Keep up to 256 ms before speech and 128 ms after it. Clipped
      // consonants at either end can change a word even in a quiet room.
      const { start, samples } = vad.front(false);
      if (!recognizer) regions.push([base + start, base + start + samples.length]);
      const audio = history();
      const offset = start - (total - audio.length);
      final = decode(audio.subarray(Math.max(0, offset - 4096), offset + samples.length + 2048));
      vad.pop();
      frames.length = 0;
      partial = final;
    }
  }
  function accept() {
    vad.acceptWaveform(window);
    total += window.length;
    frames.push(window);
    window = new Float32Array(512);
    used = 0;
    commit();
    if (!vad.isDetected()) {
      if (frames.length > 24) frames.shift();
    } else if (frames.length >= 468) {
      // maxSpeechDuration makes Silero more sensitive to pauses, but a
      // speaker may never pause. Bound the native buffer independently.
      vad.flush();
      commit();
      vad.reset();
      base += total;
      total = 0;
    } else if (frames.length % 56 === 0) {
      partial = decode(history());
    }
  }
  return {
    push(pcm: string) {
      const before = partial;
      const raw = Buffer.from(pcm, "base64");
      for (let i = 0; i < raw.length; i += 2) {
        window[used++] = raw.readInt16LE(i) / 32768;
        if (used === window.length) accept();
      }
      return before === partial ? "" : partial;
    },
    finish() {
      if (used) accept();
      // Include the final short word even when the user stopped mid-window.
      accept();
      accept();
      vad.flush();
      commit();
      return recognizer ? final : JSON.stringify(regions);
    },
  };
}
