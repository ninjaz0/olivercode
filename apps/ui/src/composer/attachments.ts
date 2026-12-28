import type { AppClient, Attachment } from "@olivercode/contracts";
import { attachment, type Part } from "./draft.ts";
import { imageLimit } from "./limits.ts";

function dataOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result.slice(reader.result.indexOf(",") + 1))
        : reject();
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject();
    reader.readAsDataURL(blob);
  });
}
async function shrink(file: File): Promise<Blob> {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) return file;
  const bitmap = await createImageBitmap(file);
  try {
    const ratio = Math.min(
      2048 / Math.max(bitmap.width, bitmap.height),
      Math.sqrt(imageLimit / file.size) * 0.95,
    );
    if (ratio >= 1) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve) =>
      canvas.toBlob((result) => resolve(result ?? file), file.type, 0.9),
    );
  } finally {
    bitmap.close();
  }
}
export async function imagePart(file: File, resize: boolean): Promise<Part> {
  const smaller = resize || file.size > imageLimit ? await shrink(file).catch(() => file) : file;
  const blob = smaller.size < file.size ? smaller : file;
  if (blob.size > imageLimit) throw new Error("image_too_large");
  const data = await dataOf(blob);
  if (!data || !/^image\/[a-z0-9.+-]+$/i.test(blob.type)) throw new Error("invalid_image");
  const part = attachment({ type: "image", mimeType: blob.type, data }, file.name || undefined);
  if (blob !== file && "file" in part) part.original = file;
  return part;
}
export function pathPart(path: string, bytes?: number): Part {
  const file: Attachment = { type: "file", path };
  const part = attachment(file);
  if ("file" in part && bytes !== undefined) part.bytes = bytes;
  return part;
}

export async function droppedPart(
  file: File,
  shell: Pick<AppClient["shell"], "pathForFile">,
  resize: boolean,
): Promise<Part | undefined> {
  // Electron needs the original File, including when the drop represents a directory.
  let path: string | undefined;
  try {
    path = await shell.pathForFile?.(file);
  } catch {
    // A browser image or a virtual file may have no native path.
  }
  if (path && /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path)) return pathPart(path, file.size);
  if (/^image\//i.test(file.type)) return imagePart(file, resize);
}
