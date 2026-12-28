import type { AppClient, Attachment } from "@olivercode/contracts";
import type { Part } from "./draft.ts";
import { words } from "./text.ts";

const MiB = 1024 * 1024;
export const imageLimit = 10 * MiB;
export function tooLong(text: string) {
  if (text.length <= 120000) return false;
  let left = 120000;
  for (const _ of text) if (--left < 0) return true;
  return false;
}
export function sizeOf(file: Attachment) {
  if (file.type === "file") return 0;
  const { data } = file;
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}
export function inputError(text?: string, attachments: Attachment[] = []) {
  if (text && tooLong(text)) return "message_too_long";
  if (attachments.length > 100) return "too_many_attachments";
  let total = 0;
  for (const file of attachments) {
    const bytes = sizeOf(file);
    if (bytes > imageLimit) return "image_too_large";
    total += bytes;
    if (total > 80 * MiB) return "images_too_large";
  }
}
export function problem(parts: Part[]) {
  const code = inputError(
    undefined,
    parts.flatMap((p) => ("file" in p ? [p.file] : [])),
  );
  if (code)
    return {
      message_too_long: words.tooLong,
      too_many_attachments: words.tooMany,
      image_too_large: words.bigImage,
      images_too_large: words.bigImages,
    }[code];
  if (parts.some((p) => "file" in p && p.file.type === "file" && (p.bytes ?? 0) > 50 * MiB))
    return words.bigFile;
}
export function shouldAttach(
  text: string,
  from: number,
  to: number,
  value: string,
  force: boolean,
) {
  return (
    !force &&
    (new TextEncoder().encode(value).length >= 32768 ||
      tooLong(text.slice(0, from) + value + text.slice(to)))
  );
}
export function pasted(text: string): Part {
  const bytes = new TextEncoder().encode(text).length;
  const id = crypto.randomUUID();
  return {
    id,
    label: words.pasted(Math.ceil(bytes / 1024), text.trim().slice(0, 20)),
    file: { type: "file", path: `pasted-${id}.txt` },
    paste: text,
    bytes,
  };
}
export async function materialize(shell: AppClient["shell"], parts: Part[]) {
  const result: Attachment[] = [];
  for (const part of parts) {
    if (!("file" in part)) continue;
    if (part.paste === undefined) result.push(part.file);
    else result.push({ type: "file", path: (await shell.pasteText({ text: part.paste })).path });
  }
  return result;
}
