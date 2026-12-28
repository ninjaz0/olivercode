import type { DraftStore } from "../../composer/draft.ts";
import { prose } from "./ReadAloudText.ts";
import { t } from "./text.ts";

// Local excerpt only. Pull the beginning and the conclusion even when the
// reply is longer than the currently mounted virtual page.
export function summarize(text: string) {
  const body = prose(text) || text.trim();
  if (body.length <= 640) return body;
  const head = body.slice(0, 230).replace(/[\ud800-\udbff]$/, "");
  const tail = body.slice(-400).replace(/^[\udc00-\udfff]/, "");
  return `${head}…\n${tail}`;
}
export function appendConclusion(draft: DraftStore, text: string) {
  const state = draft.get();
  const value = `${t.branchConclusion}\n${summarize(text)}`;
  if (state.editing) draft.replace(value);
  else draft.insert((state.text ? "\n\n" : "") + value, state.text.length, state.text.length);
}
