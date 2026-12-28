import { type FileHandle, statfs } from "node:fs/promises";
import { ServiceError, type SpeechModel } from "@olivercode/contracts";

export type Provider = Exclude<NonNullable<SpeechModel["provider"]>, "local">;
export type Source = { provider: Provider; url: string };
// CDN nodes differ by region and change over time. Every file is checked
// against its SHA-256 anyway, so any host under the official domains is fine.
const hosts = {
  modelscope: /^(?:[a-z0-9-]+\.)*modelscope\.cn$/,
  huggingface: /^(?:[a-z0-9-]+\.)*(?:huggingface\.co|hf\.co)$/,
};

async function responseFor(source: Source, offset: number, signal: AbortSignal) {
  let target = new URL(source.url);
  for (let i = 0; i <= 5; i++) {
    if (
      target.protocol !== "https:" ||
      target.username ||
      target.password ||
      target.port ||
      !hosts[source.provider].test(target.hostname)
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
    target = new URL(location, target);
  }
  throw new ServiceError("failed");
}

export async function transfer(
  dir: string,
  file: FileHandle,
  size: number,
  source: Source,
  hasFallback: boolean,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  let offset = (await file.stat()).size;
  if (offset === size) return;
  if (offset > size) {
    await file.truncate(0);
    offset = 0;
  }
  const timeout = new AbortController();
  const stop = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), hasFallback ? 10000 : 30000);
  try {
    const response = await responseFor(source, offset, stop).catch((error) => {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError("offline");
    });
    try {
      if (!response.body || (response.status !== 200 && response.status !== 206))
        throw new ServiceError("offline");
      // ModelScope may send 200 with the exact requested range for non-LFS files.
      const range = response.headers.get("content-range");
      if (response.status === 200 && !range) offset = 0;
      else if (range !== `bytes ${offset}-${size - 1}/${size}`) throw new ServiceError("damaged");
      const length = response.headers.get("content-length");
      if (length && Number(length) !== size - offset) throw new ServiceError("damaged");
      if (!offset) await file.truncate(0);
      const { bavail, bsize } = await statfs(dir);
      if (bavail * bsize < size - offset) throw new ServiceError("no_space");
      const reader = response.body.getReader();
      let start = Date.now(),
        previous = offset;
      try {
        for (;;) {
          timer.refresh();
          const { value, done } = await reader.read().catch(() => {
            throw new ServiceError("offline");
          });
          if (done) break;
          stop.throwIfAborted();
          if (offset + value.byteLength > size) throw new ServiceError("damaged");
          let sent = 0;
          while (sent < value.length) {
            const { bytesWritten } = await file.write(value, sent, value.length - sent, offset);
            if (!bytesWritten) throw new ServiceError("failed");
            offset += bytesWritten;
            sent += bytesWritten;
          }
          progress(offset);
          const elapsed = Date.now() - start;
          if (hasFallback && offset < size && elapsed >= 15000) {
            if ((offset - previous) * 1000 < 64 * 1024 * elapsed) throw new ServiceError("offline");
            start = Date.now();
            previous = offset;
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== size) throw new ServiceError("offline");
      await file.sync();
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
  }
}
