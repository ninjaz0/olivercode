import type { DatabaseSync } from "node:sqlite";
import {
  type Attachment,
  type RemoteCall,
  remoteChunk,
  remoteImageCount,
  remoteImageLimit,
} from "@olivercode/contracts";
import { deny } from "./devices.ts";

type Upload = Extract<RemoteCall, { type: "upload" }>;
const day = 86400000;

// Chunks are never paths or browser URLs. Only the owner can resume or attach them.
export function photos(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_photos (
    device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    image TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, updated INTEGER NOT NULL,
    offset INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(device,image,offset)
  )`);
  const purge = () =>
    db.prepare("DELETE FROM mobile_photos WHERE updated<=?").run(Date.now() - day);
  function upload(device: string, c: Upload) {
    purge();
    const row = db
      .prepare(
        "SELECT mime,size,SUM(length(content)) AS bytes FROM mobile_photos WHERE device=? AND image=?",
      )
      .get(device, c.imageId);
    const offset = Number(row?.bytes ?? 0);
    if (offset && (row?.mime !== c.mimeType || row.size !== c.size)) deny("stale");
    if (c.data === undefined) return { type: "upload" as const, offset };
    const bytes = Buffer.from(c.data, "base64");
    if (c.offset !== offset) deny("stale");
    if (bytes.length !== Math.min(remoteChunk, c.size - offset) || !bytes.length) deny("invalid");
    const usage = db
      .prepare(
        "SELECT COUNT(DISTINCT image) AS total,SUM(length(content)) AS used FROM mobile_photos WHERE device=?",
      )
      .get(device);
    if (
      (!offset && Number(usage?.total) >= 64) ||
      Number(usage?.used) + bytes.length > remoteImageCount * remoteImageLimit
    )
      deny("too_large");
    const now = Date.now();
    db.prepare("UPDATE mobile_photos SET updated=? WHERE device=? AND image=?").run(
      now,
      device,
      c.imageId,
    );
    db.prepare("INSERT INTO mobile_photos VALUES(?,?,?,?,?,?,?)").run(
      device,
      c.imageId,
      c.mimeType,
      c.size,
      now,
      c.offset,
      bytes,
    );
    return { type: "upload" as const, offset: offset + bytes.length };
  }
  function read(device: string, images?: string[]): Attachment[] | undefined {
    if (!images?.length) return;
    purge();
    if (new Set(images).size !== images.length) deny("invalid");
    return images.map((image) => {
      const rows = db
        .prepare(
          "SELECT content,mime,size FROM mobile_photos WHERE device=? AND image=? ORDER BY offset",
        )
        .all(device, image);
      const first = rows[0];
      if (!first) deny("stale");
      const bytes = Buffer.concat(rows.map((r) => r.content as Uint8Array));
      if (bytes.length !== first.size) deny("stale");
      const mimeType =
        bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
          ? "image/png"
          : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
            ? "image/jpeg"
            : /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6))
              ? "image/gif"
              : bytes.toString("ascii", 0, 4) === "RIFF" &&
                  bytes.toString("ascii", 8, 12) === "WEBP"
                ? "image/webp"
                : undefined;
      if (!mimeType || mimeType !== first.mime) deny("invalid");
      return { type: "image", mimeType, data: bytes.toString("base64") };
    });
  }
  function remove(device: string, images?: string[]) {
    for (const image of images ?? [])
      db.prepare("DELETE FROM mobile_photos WHERE device=? AND image=?").run(device, image);
  }
  return { upload, read, remove, purge };
}
