import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";

// Only materialize a paste when sending. The path can outlive this window (queued messages).
export async function savePaste(root: string, text: string) {
  if (Buffer.byteLength(text) > 50 * 1024 * 1024) throw new ServiceError("file_too_large");
  const folder = join(root, "pasted-text");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `pasted-${randomUUID()}.txt`);
  await writeFile(path, text, { flag: "wx", mode: 0o600, flush: true });
  return realpath(path);
}
