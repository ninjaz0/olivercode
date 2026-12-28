import type { Conversation, Query } from "@olivercode/contracts";
export function mockPage(
  c: Conversation,
  { cursor, limit, direction }: NonNullable<Extract<Query, { type: "conversation" }>["page"]>,
) {
  const all = c.entries;
  const i = cursor ? all.findIndex((e) => e.entryId === cursor) : all.length;
  if (i < 0) throw new Error("invalid_cursor");
  const prompts = all.flatMap((e, i) => (e.kind === "message" && e.role === "user" ? [i] : []));
  const at =
    direction === "around"
      ? i
      : direction === "previous" || direction === "last"
        ? prompts.findLast((p) => p < i)
        : direction === "next"
          ? prompts.find((p) => p > i)
          : undefined;
  const start =
    at !== undefined
      ? Math.max(0, at - Math.floor((limit - 1) / 2))
      : direction === "after"
        ? i + 1
        : Math.max(0, i - limit);
  const entries = all.slice(start, direction === "before" ? i : start + limit);
  const first = all[prompts[0] ?? -1];
  return {
    ...c,
    entries,
    page: {
      older: start > 0,
      newer: start + entries.length < all.length,
      target: at !== undefined ? all[at]?.entryId : undefined,
      firstPrompt: first?.kind === "message" ? first.text : undefined,
    },
  };
}
