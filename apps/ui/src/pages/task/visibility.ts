import type { Entry, Turn } from "@olivercode/contracts";
export function visibleResponses(
  entries: Entry[],
  turns: Turn[],
  turnMode: boolean,
  reveal: boolean,
) {
  if (!turnMode || reveal) return entries;
  const writing = new Set(
    turns.filter((t) => t.state === "running" && !t.agentEndedAt).map((t) => t.turnId),
  );
  if (!writing.size) return entries;
  const steered = new Set<string>();
  // A steering prompt closes the preceding exchange even within a running turn.
  const keep = entries.map(() => true);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.kind !== "message" || !writing.has(e.turnId)) continue;
    if (e.role === "steering") steered.add(e.turnId);
    if (e.role === "assistant" && !steered.has(e.turnId)) keep[i] = false;
  }
  return entries.filter((_, i) => keep[i]);
}
