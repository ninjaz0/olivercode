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
const line = z.strictObject({
  ...description,
  kind: z.literal("line"),
  items: z
    .array(z.strictObject({ label: caption, value: z.number().min(-1e15).max(1e15) }))
    .min(2)
    .max(120),
});
const pie = bars
  .extend({ kind: z.literal("pie") })
  .refine((data) => data.items.some((item) => item.value > 0));
const flow = z
  .strictObject({
    ...description,
    kind: z.literal("flow"),
    steps: z.array(caption).min(2).max(32),
    // One-based step numbers. Without explicit links the steps run in order.
    links: z
      .array(
        z.strictObject({
          from: z.int().positive(),
          to: z.int().positive(),
          label: caption.optional(),
        }),
      )
      .min(1)
      .max(64)
      .optional(),
  })
  .refine(
    ({ steps, links }) =>
      !links ||
      links.every(({ from, to }) => from <= steps.length && to <= steps.length && from !== to),
  );
export const PageTag = z.enum([
  "main",
  "section",
  "article",
  "header",
  "footer",
  "div",
  "p",
  "span",
  "strong",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "ul",
  "ol",
  "li",
  "details",
  "summary",
  "blockquote",
  "code",
  "pre",
  "small",
  "mark",
  "br",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);
export const PageClass = z.enum(["grid", "card", "accent", "muted"]);
export const PageToken = z.union([
  z.string().max(32768),
  z.strictObject({ tag: PageTag, className: PageClass.optional() }),
  z.strictObject({ end: PageTag }),
]);
export type PageToken = z.infer<typeof PageToken>;
export const Visual = z.discriminatedUnion("kind", [
  bars,
  line,
  pie,
  flow,
  z
    .strictObject({
      ...description,
      kind: z.literal("page"),
      tokens: z.array(PageToken).min(1).max(1200),
    })
    .refine(
      ({ tokens }) =>
        tokens.reduce((n, token) => n + (typeof token === "string" ? token.length : 0), 0) <= 32768,
    ),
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
  line,
  pie,
  flow,
  z.strictObject({ ...description, kind: z.literal("page"), html: z.string().min(1).max(32768) }),
  z.strictObject({ ...description, kind: z.literal("html"), html: z.string().min(1).max(16384) }),
]);
export type RenderInput = z.infer<typeof RenderInput>;
