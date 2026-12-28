import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type RemoteCall, type RemoteReply, remoteChunk } from "@olivercode/contracts";
import { native, stamp } from "../../../files/src/paths.ts";
import { deny } from "../devices.ts";
import { inspectFile, source } from "./inventory.ts";

// Only a signed request for the same device and task may continue this read.
// No open descriptors or file content are retained between requests.
export function downloads() {
  const streams = new Map<string, { key: string; hash: string; size: number; identity: string }>();
  return async (
    deviceId: string,
    dir: string,
    call: Extract<RemoteCall, { type: "download" }>,
    signal: AbortSignal,
  ): Promise<RemoteReply> => {
    const { path, taskId, offset } = call;
    const key = JSON.stringify([deviceId, taskId, dir, path]);
    const identity = stamp(source(dir, path));
    const stream = call.stream ?? randomUUID();
    if (!call.stream) {
      if (offset) deny("invalid");
      const { hash, size } = await inspectFile(dir, path, signal);
      if (streams.size >= 64) streams.delete(streams.keys().next().value ?? "");
      streams.set(stream, { key, hash, size, identity });
    }
    const entry = streams.get(stream);
    if (!entry || entry.key !== key || entry.identity !== identity || offset > entry.size)
      deny("stale");
    const { hash, size } = entry;
    const file = await open(
      native(join(dir, path)),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const check = async () => {
        signal.throwIfAborted();
        if (
          stamp(await file.stat({ bigint: true })) !== identity ||
          stamp(source(dir, path)) !== identity
        )
          deny("stale");
      };
      await check();
      const part = Buffer.allocUnsafe(Math.min(remoteChunk, size - offset));
      const { bytesRead } = await file.read(part, 0, part.length, offset);
      await check();
      if (bytesRead !== part.length) deny("stale");
      if (offset + bytesRead === size) streams.delete(stream);
      return { type: "download", size, hash, stream, data: part.toString("base64") };
    } finally {
      await file.close();
    }
  };
}
