import { createHash, randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { ComputersApi, RemoteReply, remoteChunk, ServiceError } from "@olivercode/contracts";
import type { Call } from "./wire.ts";

// The renderer and the peer can supply only a relative source. Only the
// native save picker chooses a destination, and it never crosses IPC.
export async function computerDownload(
  input: unknown,
  save: (name: string, extension: string) => Promise<string | null>,
  read: (call: Call) => Promise<unknown>,
) {
  const { hostId, path, taskId } = ComputersApi.methods.download.input.parse(input);
  const name = path.split("/").at(-1) ?? "";
  const ext = name.split(".").at(-1)?.toLowerCase() ?? "";
  const safe = /^(?:png|jpe?g|webp|gif|pdf|md|txt|json|csv|xlsx|docx|pptx|zip|mp4|wav|webm)$/;
  const target = await save(name, safe.test(ext) ? ext : "download");
  if (!target) return { saved: false };
  const temp = join(dirname(target), `.oc-${randomUUID()}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      const hash = createHash("sha256");
      let offset = 0,
        stream: string | undefined,
        expected: string | undefined,
        total: number | undefined;
      for (;;) {
        const reply = RemoteReply.parse(
          await read({
            service: "computers",
            method: "visit",
            input: { hostId, call: { type: "download", taskId, path, offset, stream } },
          }),
        );
        if (reply.type === "error") throw new ServiceError(reply.code);
        if (reply.type !== "download") throw new ServiceError("unavailable");
        stream ??= reply.stream;
        expected ??= reply.hash;
        total ??= reply.size;
        const bytes = Buffer.from(reply.data, "base64");
        if (
          stream !== reply.stream ||
          expected !== reply.hash ||
          total !== reply.size ||
          bytes.length !== Math.min(remoteChunk, total - offset)
        )
          throw new ServiceError("stale");
        hash.update(bytes);
        await file.writeFile(bytes);
        offset += bytes.length;
        if (offset === total) break;
        await wait(80);
      }
      if (hash.digest("hex") !== expected) throw new ServiceError("stale");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, target);
    return { saved: true };
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}
