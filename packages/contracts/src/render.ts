import { z } from "zod";

// Only inert data crosses the bridge or goes into an entry. No URLs, paths or markup.
const caption = z.string().trim().min(1).max(100);
const description = { title: caption, alt: z.string().trim().min(1).max(1000) };
const bars = z.strictObject({
  ...description,
  kind: z.literal("bars"),
  items: z
    .array(z.strictObject({ label: caption, value: z.number().min(0).max(1e15) }))
    .min(1)
    .max(24),
});
export const Visual = z.discriminatedUnion("kind", [
  bars,
  z.strictObject({
    ...description,
    kind: z.literal("table"),
    rows: z
      .array(z.array(z.string().max(160)).min(1).max(8))
      .min(1)
      .max(24),
  }),
]);
export type Visual = z.infer<typeof Visual>;

// Local tool only. The caller supplies task and turn identity out of band.
export const RenderInput = z.discriminatedUnion("kind", [
  bars,
  z.strictObject({ ...description, kind: z.literal("html"), html: z.string().min(1).max(16384) }),
]);
export type RenderInput = z.infer<typeof RenderInput>;
