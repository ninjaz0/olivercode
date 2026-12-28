import type { SkillDescriptor } from "@olivercode/contracts";
import type { DraftStore } from "../../../composer/draft.ts";

const key = (s: string) => s.normalize("NFKC").toLowerCase();
export function matchingSkills(items: SkillDescriptor[], input: string) {
  const query = key(input.replace(/^skill:/i, ""));
  const matches = items.filter(
    (s) => s.enabled && s.control === "menu" && key(s.name).includes(query),
  );
  return matches.sort((a, b) => Number(key(b.name) === query) - Number(key(a.name) === query));
}
export async function insertSkill(
  draft: DraftStore,
  from: number,
  to: number,
  expand: () => Promise<string>,
  current: () => boolean,
) {
  const before = draft.get();
  const value = await expand();
  const next = draft.get();
  if (
    !current() ||
    next.text !== before.text ||
    next.start !== before.start ||
    next.end !== before.end ||
    next.editing !== before.editing
  )
    throw new Error("skill_changed");
  draft.insert(value, from, to);
}
