import type { AppSettings, QueuedMessage } from "@olivercode/contracts";
import { words } from "./text.ts";
export function intention(
  value: AppSettings["followUp"],
  reverse: boolean,
  steer: boolean,
): QueuedMessage["when"] {
  if (reverse) return value === "next_turn" && steer ? "next_step" : "next_turn";
  if (value === "now") return "interrupt";
  return steer ? value : "next_turn";
}
export function deliveryLabel(when: QueuedMessage["when"]) {
  return {
    next_step: words.queued,
    next_turn: words.nextTurn,
    interrupt: words.interrupt,
    now: words.now,
  }[when];
}
