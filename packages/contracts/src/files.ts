// Files inside a trusted folder. `path` is always relative with "/" separators.
import { z } from "zod";
import { done, id, type ServiceDef, time } from "./service.ts";

export const FileItem = z.object({
  name: id,
  path: id,
  kind: z.enum(["file", "dir", "link", "other"]),
  size: time.optional(),
  // Excluded from snapshots, so changes here cannot be undone.
  ignored: z.boolean().default(false),
});
export type FileItem = z.infer<typeof FileItem>;
export const TextEncoding = z.enum(["utf8", "utf8bom", "utf16le", "utf16be", "gb18030"]);
export type TextEncoding = z.infer<typeof TextEncoding>;
export const FileContent = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    encoding: TextEncoding,
    eol: z.enum(["lf", "crlf"]),
    hash: id,
    size: time,
    truncated: z.boolean(),
  }),
  // `data` is base64 and only present for images small enough to show.
  z.object({
    kind: z.literal("binary"),
    mimeType: z.string(),
    size: time,
    hash: id,
    data: z.string().optional(),
  }),
  z.object({ kind: z.literal("missing") }),
]);
export type FileContent = z.infer<typeof FileContent>;
const at = { projectDir: id, path: id };
export const FilesApi = {
  methods: {
    list: {
      input: z.strictObject({ projectDir: id, path: z.string() }),
      output: z.object({ items: z.array(FileItem), truncated: z.boolean() }),
    },
    find: {
      input: z.strictObject({
        projectDir: id,
        query: z.string(),
        limit: z.int().min(1).max(200).optional(),
      }),
      output: z.object({ paths: z.array(id) }),
    },
    read: { input: z.strictObject(at), output: FileContent },
    write: {
      input: z.strictObject({
        ...at,
        text: z.string(),
        encoding: TextEncoding,
        eol: z.enum(["lf", "crlf"]),
        // Hash from read. Saving fails with "conflict" when the file has changed since.
        baseHash: id,
      }),
      output: z.discriminatedUnion("status", [
        z.object({ status: z.literal("saved"), hash: id }),
        z.object({ status: z.literal("conflict"), current: FileContent }),
      ]),
    },
    // A new empty folder for a task without a project. The caller still sends `trust`.
    makeScratch: {
      input: z.strictObject({ name: z.string() }),
      output: z.object({ projectDir: id }),
    },
    watch: { input: z.strictObject({ projectDir: id }), output: done },
    unwatch: { input: z.strictObject({ projectDir: id }), output: done },
  },
  // Coalesced. An empty `paths` means too much changed, read again.
  events: z.object({
    type: z.literal("changed"),
    projectDir: id,
    paths: z.array(id),
    watchFailed: z.boolean().optional(),
  }),
} satisfies ServiceDef;
