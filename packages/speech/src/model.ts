import { createHash } from "node:crypto";
import { type FileHandle, lstat, mkdir, open, rename, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError, type SpeechModel } from "@olivercode/contracts";

const source =
  "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
const release = `${source}/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/`;
export const files = [
  {
    name: "model.int8.onnx",
    url: `${release}model.int8.onnx`,
    bytes: 239233841,
    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
  },
  {
    name: "tokens.txt",
    url: `${release}tokens.txt`,
    bytes: 315894,
    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
  },
  {
    name: "vad.onnx",
    url: "https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx",
    bytes: 1250932,
    sha256: "59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b",
  },
];

export const modelInfo = {
  name: "SenseVoiceSmall INT8",
  source,
  original: "https://modelscope.cn/models/iic/SenseVoiceSmall",
  author: "阿里巴巴集团 FunAudioLLM / FunASR",
  converter: "sherpa-onnx / csukuangfj",
  vad: {
    name: "Silero VAD",
    source: "https://github.com/snakers4/silero-vad",
    license:
      "https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE",
  },
  bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  license: {
    name: "FunASR 1.1",
    url: "https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md",
  },
};

type Asset = (typeof files)[number];
type Problem = NonNullable<SpeechModel["error"]>;

async function info(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function directory(dir: string, create = false) {
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await info(dir);
  if (stat && !stat.isDirectory()) throw new ServiceError("damaged");
  return !!stat;
}

async function regular(path: string) {
  const stat = await info(path);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new ServiceError("damaged");
  return stat;
}

async function checkedOpen(path: string, write: boolean) {
  const before = await regular(path);
  const file = await open(path, write ? (before ? "r+" : "wx+") : "r", 0o600);
  try {
    const after = await file.stat();
    if (
      !after.isFile() ||
      after.nlink !== 1 ||
      (before && (before.dev !== after.dev || before.ino !== after.ino))
    )
      throw new ServiceError("damaged");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function valid(path: string, asset: Asset, signal?: AbortSignal) {
  if ((await regular(path))?.size !== asset.bytes) return false;
  const file = await checkedOpen(path, false);
  try {
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false, signal }))
      hash.update(chunk);
    return hash.digest("hex") === asset.sha256;
  } finally {
    await file.close();
  }
}

// Only follow HTTPS redirects between publisher-controlled distribution hosts.
// In particular a redirect cannot turn a model request into a local network request.
async function responseFor(url: string, offset: number, signal: AbortSignal) {
  for (let i = 0; i <= 5; i++) {
    const target = new URL(url);
    if (
      target.protocol !== "https:" ||
      target.username ||
      target.password ||
      target.port ||
      !(
        target.hostname === "huggingface.co" ||
        target.hostname.endsWith(".hf.co") ||
        target.hostname === "raw.githubusercontent.com"
      )
    )
      throw new ServiceError("failed");
    const response = await fetch(target, {
      headers: { "Accept-Encoding": "identity", ...(offset ? { Range: `bytes=${offset}-` } : {}) },
      redirect: "manual",
      signal,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new ServiceError("failed");
    url = new URL(location, target).href;
  }
  throw new ServiceError("failed");
}

async function transfer(
  dir: string,
  file: FileHandle,
  asset: Asset,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  let offset = (await file.stat()).size;
  if (offset === asset.bytes) return;
  if (offset > asset.bytes) {
    await file.truncate(0);
    offset = 0;
  }
  const timeout = new AbortController();
  const stop = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), 30000);
  try {
    const response = await responseFor(asset.url, offset, stop).catch((error) => {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError("offline");
    });
    try {
      if (!response.body || (response.status !== 200 && response.status !== 206))
        throw new ServiceError("offline");
      if (response.status === 200) offset = 0;
      else if (
        response.headers.get("content-range") !==
        `bytes ${offset}-${asset.bytes - 1}/${asset.bytes}`
      )
        throw new ServiceError("damaged");
      const length = response.headers.get("content-length");
      if (length && Number(length) !== asset.bytes - offset) throw new ServiceError("damaged");
      if (!offset) await file.truncate(0);
      const { bavail, bsize } = await statfs(dir);
      if (bavail * bsize < asset.bytes - offset) throw new ServiceError("no_space");
      const reader = response.body.getReader();
      try {
        for (;;) {
          timer.refresh();
          const { value, done } = await reader.read().catch(() => {
            throw new ServiceError("offline");
          });
          if (done) break;
          stop.throwIfAborted();
          if (offset + value.byteLength > asset.bytes) throw new ServiceError("damaged");
          let sent = 0;
          while (sent < value.length) {
            const { bytesWritten } = await file.write(value, sent, value.length - sent, offset);
            if (!bytesWritten) throw new ServiceError("failed");
            offset += bytesWritten;
            sent += bytesWritten;
          }
          progress(offset);
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== asset.bytes) throw new ServiceError("offline");
      await file.sync();
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
  }
}

function problem(error: unknown): Problem {
  if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") return "no_space";
  if (
    error instanceof ServiceError &&
    (error.code === "offline" || error.code === "damaged" || error.code === "no_space")
  )
    return error.code;
  return "failed";
}

// A file only loses its .part suffix after verification. A power cut anywhere
// between two renames leaves a resumable set, never a usable partial model.
export function modelStore(
  dir: string,
  publish: (model: SpeechModel) => void,
  assets: readonly Asset[] = files,
) {
  const base = { ...modelInfo, bytes: assets.reduce((sum, file) => sum + file.bytes, 0) };
  let current: SpeechModel | undefined;
  let job: { abort: AbortController; done: Promise<void> } | undefined;
  let failure: Problem | undefined;
  async function inspect(signal?: AbortSignal): Promise<SpeechModel> {
    let received = 0;
    let broken = false;
    let complete = 0;
    try {
      if (await directory(dir))
        for (const asset of assets) {
          const path = join(dir, asset.name);
          if (await valid(path, asset, signal)) {
            received += asset.bytes;
            complete++;
          } else {
            if (await regular(path)) broken = true;
            received += Math.min((await regular(`${path}.part`))?.size ?? 0, asset.bytes);
          }
        }
    } catch (error) {
      signal?.throwIfAborted();
      return { ...base, state: "broken", error: problem(error) };
    }
    if (complete === assets.length) return { ...base, state: "ready" };
    return {
      ...base,
      state: broken || failure === "damaged" ? "broken" : "missing",
      received,
      error: failure ?? (broken ? "damaged" : undefined),
    };
  }
  async function install(signal: AbortSignal) {
    let received = 0;
    let last = 0;
    await directory(dir, true);
    for (const asset of assets) {
      signal.throwIfAborted();
      const path = join(dir, asset.name);
      const part = `${path}.part`;
      if (!(await valid(path, asset, signal))) {
        const file = await checkedOpen(part, true);
        try {
          await transfer(dir, file, asset, signal, (bytes) => {
            current = { ...base, state: "downloading", received: received + bytes };
            if (Date.now() - last >= 150) {
              publish(current);
              last = Date.now();
            }
          });
        } finally {
          await file.close();
        }
        signal.throwIfAborted();
        if (!(await valid(part, asset, signal))) {
          await unlink(part);
          throw new ServiceError("damaged");
        }
        signal.throwIfAborted();
        await rename(part, path);
      }
      received += asset.bytes;
    }
  }
  return {
    busy: () => !!job,
    async status(signal?: AbortSignal) {
      if (current) return current;
      const model = await inspect(signal);
      return current ?? model;
    },
    download() {
      if (job) return;
      failure = undefined;
      current = { ...base, state: "downloading", received: 0 };
      const abort = new AbortController();
      const done = install(abort.signal)
        .then(
          (): SpeechModel => ({ ...base, state: "ready" }),
          async (error) => {
            if (!abort.signal.aborted) failure = problem(error);
            return inspect();
          },
        )
        .then((model) => {
          current = undefined;
          job = undefined;
          publish(model);
        });
      job = { abort, done };
      publish(current);
    },
    async cancel() {
      job?.abort.abort();
      await job?.done;
    },
    async remove() {
      if (await directory(dir))
        for (const { name } of assets) {
          for (const path of [join(dir, name), join(dir, `${name}.part`)]) {
            if (await info(path)) await unlink(path);
          }
        }
      failure = undefined;
      publish({ ...base, state: "missing" });
    },
  };
}
