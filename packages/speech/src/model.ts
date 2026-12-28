import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError, type SpeechModel, type VoiceModel } from "@olivercode/contracts";
import { type Provider, type Source, transfer } from "./download.ts";
import { meloFiles, meloInfo } from "./melo.ts";

const source =
  "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
const release = `${source}/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/`;
const mirror =
  "https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/";
export const silero = {
  name: "vad.onnx",
  url: "https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx",
  bytes: 1250932,
  sha256: "59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b",
};
type Digest = { name: string; bytes: number; sha256: string };
type Asset = Digest & { sources: Source[] };
function asset(name: string, bytes: number, sha256: string): Asset {
  return {
    name,
    bytes,
    sha256,
    sources: [
      { provider: "modelscope", url: mirror + name },
      { provider: "huggingface", url: release + name },
    ],
  };
}
export const files = [
  asset(
    "model.int8.onnx",
    239233841,
    "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
  ),
  asset("tokens.txt", 315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"),
];

export const fullFiles = [
  asset(
    "model.onnx",
    937617178,
    "977016bd9c79f9eb343430b5cc305e07ab64d5212dff41b0dcfa1694bee9a8cb",
  ),
  ...files.slice(1),
];
export const catalog = {
  int8: files,
  fp32: fullFiles,
  melo: meloFiles.map((f) => ({ ...f, name: `melo-${f.name}` })),
};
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

async function valid(path: string, asset: Digest, signal?: AbortSignal) {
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

async function replace(path: string, data: Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function verifyBundledVad(dir: string, signal: AbortSignal) {
  if (!(await valid(join(dir, silero.name), silero, signal))) throw new ServiceError("damaged");
}

export async function prepareVad(dir: string, bundled: string, signal: AbortSignal) {
  const path = join(dir, silero.name);
  if (await valid(path, silero, signal)) return;
  signal.throwIfAborted();
  const file = await checkedOpen(bundled, false);
  try {
    if ((await file.stat()).size !== silero.bytes) throw new ServiceError("damaged");
    const data = await file.readFile({ signal });
    if (createHash("sha256").update(data).digest("hex") !== silero.sha256)
      throw new ServiceError("damaged");
    signal.throwIfAborted();
    await replace(path, data);
  } finally {
    await file.close();
  }
}

async function downloadFile(
  dir: string,
  asset: Asset,
  signal: AbortSignal,
  progress: (provider: Provider, bytes: number) => void,
) {
  const path = join(dir, asset.name),
    part = `${path}.part`;
  for (const [index, source] of asset.sources.entries()) {
    const more = index + 1 < asset.sources.length;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const file = await checkedOpen(part, true);
      let prefix: number;
      try {
        prefix = (await file.stat()).size;
        progress(source.provider, Math.min(prefix, asset.bytes));
        await transfer(dir, file, asset.bytes, source, more, signal, (bytes) =>
          progress(source.provider, bytes),
        );
      } catch (error) {
        signal.throwIfAborted();
        if (!more || !(error instanceof ServiceError) || error.code === "no_space") throw error;
        break;
      } finally {
        await file.close();
      }
      signal.throwIfAborted();
      if (await valid(part, asset, signal)) {
        signal.throwIfAborted();
        await rename(part, path);
        return source.provider;
      }
      await unlink(part);
      // A bad prefix can come from a previous mirror. Give the last source
      // one clean try before asking the user to download again.
      if (more) break;
      if (!prefix || attempt || index === 0) throw new ServiceError("damaged");
    }
  }
  throw new ServiceError("offline");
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
  bundledVad?: string,
  id: VoiceModel = "int8",
) {
  const base = {
    ...modelInfo,
    id,
    ...(id === "melo" ? meloInfo : id === "fp32" ? { name: "SenseVoiceSmall FP32" } : {}),
    bytes: assets.reduce((sum, file) => sum + file.bytes, 0),
  };
  let current: SpeechModel | undefined;
  let job: { abort: AbortController; done: Promise<void> } | undefined;
  let failure: Problem | undefined;
  const stamp = join(dir, id === "int8" ? "model.source" : `${id}.source`);
  async function provider(): Promise<Provider | "local"> {
    const marker = await regular(stamp);
    if (marker && marker.size <= 16) {
      const file = await checkedOpen(stamp, false);
      try {
        const name = await file.readFile("utf8");
        if (name === "modelscope" || name === "local") return name;
      } finally {
        await file.close();
      }
    }
    return "huggingface";
  }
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
      if (complete === assets.length)
        return { ...base, provider: await provider(), state: "ready" };
    } catch (error) {
      signal?.throwIfAborted();
      return { ...base, state: "broken", error: problem(error) };
    }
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
      if (!(await valid(path, asset, signal))) {
        const from = await downloadFile(dir, asset, signal, (source, bytes) => {
          const switched = current?.provider !== source || (!current?.received && bytes > 0);
          current = { ...base, provider: source, state: "downloading", received: received + bytes };
          if (switched || Date.now() - last >= 150 || bytes === asset.bytes) {
            publish(current);
            last = Date.now();
          }
        });
        if (asset === assets[0]) await replace(stamp, Buffer.from(from));
      }
      received += asset.bytes;
    }
    return provider();
  }
  return {
    async reuse(sourceDir: string, signal: AbortSignal) {
      if (job || !(await directory(sourceDir))) throw new ServiceError("damaged");
      await directory(dir, true);
      const pending: { tmp: string; path: string }[] = [];
      try {
        for (const asset of assets) {
          signal.throwIfAborted();
          const path = join(dir, asset.name);
          if (await valid(path, asset, signal)) continue;
          // Another OliverCode installation prefixes reader files to avoid collisions.
          let source = join(sourceDir, asset.name);
          if (id === "melo" && !(await regular(source)))
            source = join(sourceDir, asset.name.slice(5));
          const file = await checkedOpen(source, false);
          try {
            if ((await file.stat()).size !== asset.bytes) throw new ServiceError("damaged");
            const tmp = `${path}.${randomUUID()}.tmp`;
            const copy = await open(tmp, "wx", 0o600);
            pending.push({ tmp, path });
            try {
              let size = 0;
              for await (const chunk of file.createReadStream({ autoClose: false, signal })) {
                size += chunk.length;
                if (size > asset.bytes) throw new ServiceError("damaged");
                await copy.writeFile(chunk);
              }
              await copy.sync();
            } finally {
              await copy.close();
            }
            if (!(await valid(tmp, asset, signal))) throw new ServiceError("damaged");
          } finally {
            await file.close();
          }
        }
        signal.throwIfAborted();
        for (const { tmp, path } of pending) {
          await rename(tmp, path);
          await unlink(`${path}.part`).catch(() => {});
        }
        if (pending.length) await replace(stamp, Buffer.from("local"));
        failure = undefined;
        publish(await inspect(signal));
      } finally {
        await Promise.all(pending.map((f) => unlink(f.tmp).catch(() => {})));
      }
    },
    async prepare(signal: AbortSignal) {
      if (bundledVad) await prepareVad(dir, bundledVad, signal);
    },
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
          (provider): SpeechModel => ({ ...base, provider, state: "ready" }),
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
      if (await directory(dir)) {
        // Both SenseVoice variants use exactly the same verified vocabulary.
        const other = id === "int8" ? "model.onnx" : "model.int8.onnx";
        const keepShared =
          id !== "melo" &&
          !!((await info(join(dir, other))) || (await info(join(dir, `${other}.part`))));
        for (const { name } of [...assets, ...(id === "melo" ? [] : [silero])]) {
          if (keepShared && (name === "tokens.txt" || name === silero.name)) continue;
          for (const path of [join(dir, name), join(dir, `${name}.part`)]) {
            if (await info(path)) await unlink(path);
          }
        }
        if (await info(stamp)) await unlink(stamp);
      }
      failure = undefined;
      publish({ ...base, state: "missing" });
    },
  };
}
