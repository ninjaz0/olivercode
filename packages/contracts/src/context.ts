import { z } from "zod";
import type { Entry, Turn } from "./index.ts";

const id = z.string().min(1);
const count = z.int().nonnegative();
export const ContextQuery = z.strictObject({
  type: z.literal("context_info"),
  taskId: id,
  offset: count.optional(),
  entryId: id.optional(),
});
export const ContextInfo = z.object({
  type: z.literal("context_info"),
  used: count.optional(),
  size: count.optional(),
  bytes: z.object({ requests: count, replies: count, tools: count, attachments: count }),
  skipped: count,
  excerpts: z.array(z.object({ entryId: id, text: z.string(), more: z.boolean().optional() })),
});
export type ContextInfo = z.infer<typeof ContextInfo>;

// The provider measures total tokens. Per-kind values describe local bytes,
// never a fabricated token allocation. Keep file bodies and hidden thoughts out.
export function contextInfo(
  entries: Entry[],
  turns: Turn[],
  omitted: string[] = [],
  offset = 0,
  entryId?: string,
  sessionId?: string | null,
): ContextInfo {
  const floor = entries.findLastIndex(
    (e) => e.kind === "divider" && e.divider === "context_cleared",
  );
  const visible = entries.slice(floor + 1);
  const ids = new Set(visible.map((e) => e.turnId));
  const kept = turns.filter((x) => ids.has(x.turnId) && !x.undone && !x.undonePaths.length);
  const allowed = new Set(kept.map((x) => x.turnId));
  const session = sessionId === undefined ? kept.at(-1)?.sessionId : sessionId;
  const usage = kept.findLast((x) => x.usage && x.sessionId === session)?.usage;
  const bytes = { requests: 0, replies: 0, tools: 0, attachments: 0 };
  const encoder = new TextEncoder();
  const length = (s: string) => encoder.encode(s).length;
  const missed = new Set(omitted);
  const excerpts: ContextInfo["excerpts"] = [];
  let skipped = 0;
  for (const e of visible) {
    if (!allowed.has(e.turnId)) continue;
    let text: string | undefined;
    if (e.kind === "message" && e.role !== "thought") {
      text = e.text;
      bytes[e.role === "assistant" ? "replies" : "requests"] += length(text);
      for (const a of e.attachments ?? [])
        bytes.attachments +=
          a.type === "file"
            ? length(a.path)
            : Math.floor((a.data.length * 3) / 4) -
              (a.data.endsWith("==") ? 2 : a.data.endsWith("=") ? 1 : 0);
    } else if (e.kind === "plan" && !e.removed && e.markdown) {
      text = e.markdown;
      bytes.replies += length(text);
    } else if (e.kind === "tool") bytes.tools += length(JSON.stringify(e));
    if (!text || !missed.has(e.entryId)) continue;
    const i = skipped++;
    if (entryId ? entryId !== e.entryId : i < offset || excerpts.length >= 10) continue;
    // Keep fixed offsets for paging, moving both sides of a split pair together.
    const boundary = (index: number) =>
      /^[\udc00-\udfff]/.test(text[index] ?? "") ? index - 1 : index;
    const end = entryId ? offset + 8192 : 90;
    excerpts.push({
      entryId: e.entryId,
      text: text.slice(entryId ? boundary(offset) : 0, boundary(end)),
      more: end < text.length,
    });
  }
  return { type: "context_info", used: usage?.used, size: usage?.size, bytes, skipped, excerpts };
}
