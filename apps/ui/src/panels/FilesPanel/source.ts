import { type AppClient, previewChunk } from "@olivercode/contracts";
import { attachment, draftFor } from "../../composer/draft.ts";
import { problem } from "../../composer/limits.ts";
import { t } from "./text.ts";

export const MiB = 1024 * 1024;
export const imagePattern = /\.(png|jpe?g|jfif|gif|webp|bmp|tiff?|avif)$/i;
export function format(path: string) {
  if (/\.(md|markdown)$/i.test(path)) return { kind: "markdown", limit: 0.25, source: true };
  if (/\.(ttf|otf|woff2?)$/i.test(path)) return { kind: "font", limit: 16 };
  if (/\.(mp3|wav|m4a|ogg|opus|flac|mp4|webm|mov|m4v|ogv)$/i.test(path))
    return { kind: "media", limit: 128 };
  if (/\.(sqlite|db|sqlite3)$/i.test(path)) return { kind: "table", limit: 32 };
  if (/\.ipynb$/i.test(path)) return { kind: "document", limit: 8, source: true };
  if (/\.(zip|jar)$/i.test(path)) return { kind: "archive", limit: 64 };
  if (/\.((doc|ppt)[xm]|epub)$/i.test(path)) return { kind: "document", limit: 50 };
  if (/\.[ct]sv$/i.test(path)) return { kind: "table", limit: 64, source: true };
  if (/\.(xlsx|xlsm)$/i.test(path)) return { kind: "table", limit: 50 };
  if (/\.pdf$/i.test(path)) return { kind: "pdf", limit: 64 };
  if (imagePattern.test(path)) return { kind: "image", limit: 32 };
}

export interface Source {
  path: string;
  file: Blob;
  cite: (place: string, excerpt?: string, png?: string) => void;
}
export async function load(
  files: AppClient["files"],
  projectDir: string,
  path: string,
  limit: number,
  signal: AbortSignal,
  sizeChanged: (bytes: number) => void,
) {
  const { size, ...ticket } = await files.openPreview({ projectDir, path });
  try {
    signal.throwIfAborted();
    sizeChanged(size);
    if (size > limit * MiB) throw new Error("limit");
    const chunks: ArrayBuffer[] = [];
    for (let offset = 0; offset < size; ) {
      signal.throwIfAborted();
      const length = Math.min(size - offset, previewChunk);
      const { data, eof } = await files.readRange({ ...ticket, offset, length });
      signal.throwIfAborted();
      const raw = atob(data);
      if (raw.length !== length || eof !== (offset + length === size)) throw new Error("invalid");
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = raw.charCodeAt(i);
      chunks.push(bytes.buffer);
      offset += length;
    }
    return new Blob(chunks);
  } finally {
    await files.closePreview(ticket).catch(() => {});
  }
}

export function citeFile(
  client: AppClient,
  taskId: string,
  path: string,
  added: () => void,
  warn: (message: string) => void,
): Source["cite"] {
  return (place, excerpt, png) => {
    const label = [path, place].filter(Boolean).join(" · ");
    const reference = [
      label,
      ...(excerpt ? excerpt.split(/\r\n?|\n/).map((s) => `> ${s}`) : []),
    ].join("\n");
    const draft = draftFor(client, taskId);
    const parts = [
      { id: crypto.randomUUID(), label, reference },
      ...(png
        ? [attachment({ type: "image", mimeType: "image/png", data: png }, t.pictureCopy)]
        : []),
    ];
    const error = problem([...draft.get().parts, ...parts]);
    if (error) return warn(error);
    draft.add(...parts);
    added();
  };
}
