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
// projectDir is the task's actual workDir, including for a separate copy.
// A handle belongs to the opening window and one version of one regular file.
// A changed file invalidates the handle. Never use a range or version as a write base.
export const previewChunk = 1024 * 1024;
const ticket = { ...at, handle: z.uuid(), version: id };
export const FilePreview = z.strictObject({ ...ticket, size: time });
export type FilePreview = z.infer<typeof FilePreview>;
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
    openPreview: { input: z.strictObject(at), output: FilePreview },
    readRange: {
      input: z.strictObject({
        ...ticket,
        offset: time,
        length: z.int().positive().max(previewChunk),
      }),
      output: z.strictObject({
        data: z.base64().max(4 * Math.ceil(previewChunk / 3)),
        eof: z.boolean(),
      }),
    },
    closePreview: { input: z.strictObject(ticket), output: done },
    // The service chooses an unused sibling. Only a complete text draft has a write hash.
    saveCopy: {
      input: z.strictObject({
        ...at,
        baseHash: z.string().regex(/^[0-9a-f]{64}$/),
        text: z.string().max(16777216),
        encoding: TextEncoding,
        eol: z.enum(["lf", "crlf"]),
      }),
      output: z.strictObject({ path: id }),
    },
    write: {
      input: z.strictObject({
        ...at,
        text: z.string(),
        encoding: TextEncoding,
        eol: z.enum(["lf", "crlf"]),
        // Hash from read. Saving fails with "conflict" when the file has changed since.
        // null means create a Markdown document in the root only if still absent.
        baseHash: id.nullable(),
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
