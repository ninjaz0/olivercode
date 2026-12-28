import { z } from "zod";
import { PermissionMode } from "./settings.ts";

const id = z.string().min(1);
const position = z.int().nonnegative();
export const Citation = z.strictObject({
  taskId: id,
  turnId: id,
  entryId: id,
  start: position,
  text: id,
  before: z.string().max(32),
  after: z.string().max(32),
  chunk: position.optional(),
  whole: z.boolean().optional(),
});
export type Citation = z.infer<typeof Citation>;
const part = { id, label: z.string() };
const content = z.strictObject({
  text: z.string(),
  start: position,
  end: position,
  direction: z.enum(["forward", "backward", "none"]),
  scroll: z.number(),
  parts: z.array(
    z.union([
      z.strictObject({
        ...part,
        reference: z.string(),
        source: Citation.optional(),
        comment: z.string().optional(),
      }),
      z.strictObject({
        ...part,
        path: id,
        paste: z.string().optional(),
        bytes: position.optional(),
      }),
      z.strictObject({ ...part, mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) }),
    ]),
  ),
});
const location = {
  taskId: id,
  turnId: id,
  scope: z.enum(["turn", "task"]),
  path: id,
  side: z.enum(["before", "after"]),
  number: position,
  lineText: z.string(),
};
export const DraftBody = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("composer"),
    ...content.shape,
    stack: z.array(content),
    beforeEdit: content.optional(),
    editing: id.optional(),
    agentId: id.optional(),
    settings: z.record(id, z.union([id, z.boolean()])),
    permission: PermissionMode.optional(),
    permissionDir: z.string().optional(),
    plan: z.boolean().optional(),
    sideId: id.nullish(),
    multi: z.array(id).optional(),
    place: z.enum(["folder", "copy"]).optional(),
    placeDir: id.optional(),
    existingCopy: z.strictObject({ dir: id, taskId: id }).optional(),
    base: z.object({ dir: id, branch: id, remote: z.boolean().optional() }).optional(),
    localStart: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("review"),
    active: id.optional(),
    drafts: z.array(
      z.strictObject({ ...location, value: z.string(), start: position, end: position }),
    ),
    notes: z.array(z.strictObject({ ...location, text: z.string() })),
    seen: z.array(z.tuple([id, id])).optional(),
  }),
]);
export type DraftBody = z.infer<typeof DraftBody>;
// A private compare-and-swap. Image bytes never enter the command log, events or saved body.
// Omitting write reads the current revision. Only new image IDs need bytes on write.
const images = z.array(
  z.strictObject({
    id,
    data: z
      .base64()
      .min(1)
      .max(14 * 1024 * 1024),
  }),
);
export const DraftExchange = z.strictObject({
  type: z.literal("draft"),
  key: id,
  taskId: id.optional(),
  write: z.strictObject({ revision: position, body: DraftBody, images }).optional(),
});
export type DraftExchange = z.infer<typeof DraftExchange>;
export const DraftResult = z.object({
  type: z.literal("draft"),
  revision: position,
  updatedAt: position.optional(),
  conflict: z.boolean().optional(),
  body: DraftBody.optional(),
  images: images.optional(),
});
export type DraftResult = z.infer<typeof DraftResult>;
