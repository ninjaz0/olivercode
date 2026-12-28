import { randomUUID } from "node:crypto";
import {
  type FilePreview,
  type FilesApi,
  type Handlers,
  previewChunk,
  ServiceError,
} from "@olivercode/contracts";
import { type Root, readBytes, same, stamp } from "./paths.ts";

type Ticket = Omit<FilePreview, "size">;
type Ranges = Pick<Handlers<typeof FilesApi>, "openPreview" | "readRange" | "closePreview">;
interface Opened {
  root: Root;
  ticket: Ticket;
  target: Awaited<ReturnType<typeof readBytes>>;
}

export function previews(root: (path: string) => Promise<Root>) {
  const opened = new Map<string, Opened>();
  function lookup({ handle, projectDir, path, version }: Ticket) {
    const entry = opened.get(handle);
    const key = entry?.ticket;
    if (key && key.projectDir === projectDir && key.path === path && key.version === version)
      return entry;
  }
  let closed = false;
  const methods: Ranges = {
    async openPreview({ projectDir, path }) {
      const dir = await root(projectDir);
      const target = await readBytes(dir, path, 0);
      if (closed) throw new ServiceError("closed");
      if (!Number.isSafeInteger(target.size)) throw new ServiceError("too_large");
      if (opened.size >= 32) throw new ServiceError("preview_limit");
      const ticket = { projectDir, path, handle: randomUUID(), version: randomUUID() };
      opened.set(ticket.handle, { root: dir, ticket, target });
      return { ...ticket, size: target.size };
    },
    async readRange(input) {
      const { offset, length, handle, projectDir, path } = input;
      const entry = lookup(input);
      if (!entry) throw new ServiceError("preview_expired");
      const { target } = entry;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > target.size ||
        !Number.isSafeInteger(length) ||
        length <= 0 ||
        length > previewChunk
      )
        throw new ServiceError("invalid_range");
      try {
        const dir = await root(projectDir);
        if (dir.dir !== entry.root.dir || !same(dir.id, entry.root.id))
          throw new ServiceError("file_changed");
        // Reopen read-only for each request. No OS file lock while the user reads.
        const current = await readBytes(dir, path, length, offset);
        if (
          current.file !== target.file ||
          !same(current.parent, target.parent) ||
          stamp(current.before) !== stamp(target.before) ||
          opened.get(handle) !== entry
        )
          throw new ServiceError("file_changed");
        return {
          data: current.bytes.toString("base64"),
          eof: offset + current.bytes.length === current.size,
        };
      } catch (error) {
        opened.delete(handle);
        throw error;
      }
    },
    async closePreview(input) {
      if (lookup(input)) opened.delete(input.handle);
      return { ok: true };
    },
  };
  return {
    methods,
    close() {
      closed = true;
      opened.clear();
    },
  };
}
