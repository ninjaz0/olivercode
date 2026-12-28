import type { DraftExchange, DraftResult } from "@olivercode/contracts";
export function mockDrafts() {
  const values = new Map<string, DraftResult>();
  return ({ taskId, key, write }: DraftExchange): DraftResult => {
    const id = JSON.stringify([taskId, key]);
    const old = values.get(id) ?? { type: "draft", revision: 0 };
    if (!write) return structuredClone(old);
    if (old.revision !== write.revision)
      return { type: "draft", revision: old.revision, conflict: true };
    const body = write.body;
    const live = new Set(
      body.kind === "composer"
        ? [body, ...body.stack, body.beforeEdit].flatMap((d) => d?.parts.map((p) => p.id) ?? [])
        : [],
    );
    const images = [...(old.images ?? []), ...write.images].filter((i) => live.has(i.id));
    const next = {
      type: "draft" as const,
      revision: old.revision + 1,
      body,
      images,
      updatedAt: Date.now(),
    };
    values.set(id, structuredClone(next));
    return { type: "draft", revision: next.revision };
  };
}
