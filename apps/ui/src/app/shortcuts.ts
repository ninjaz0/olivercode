import { text } from "./text.ts";

// The settings page and keyboard dispatcher share these rows. Task and composer
// handlers run locally, where the current prompt and focused editor are known.
export const shortcuts = [
  { id: "new", group: text.common, label: text.newTask, keys: ["Mod", "N"] },
  { id: "scratch", group: text.common, label: text.scratch, keys: ["Mod", "Alt", "N"] },
  { id: "background", group: text.common, label: text.background, keys: ["Mod", "Enter"] },
  { id: "search", group: text.common, label: text.search, keys: ["Mod", "K"] },
  { id: "find", group: text.common, label: text.find, keys: ["Mod", "F"] },
  { id: "task", group: text.common, label: text.task, keys: ["Mod", "1"] },
  { id: "board", group: text.common, label: text.board, keys: ["Mod", "2"] },
  { id: "tools", group: text.common, label: text.tools, keys: ["Mod", "3"] },
  { id: "usage", group: text.common, label: text.usage, keys: ["Mod", "U"] },
  { id: "settings", group: text.common, label: text.settings, keys: ["Mod", ","] },
  { id: "allow", group: text.work, label: text.allow, keys: ["Mod", "Enter"] },
  { id: "stop", group: text.work, label: text.stop, keys: ["Escape"] },
  { id: "stash", group: text.work, label: text.stash, keys: ["Mod", "S"] },
  { id: "editQueued", group: text.work, label: text.editQueued, keys: ["Alt", "ArrowUp"] },
  { id: "undo", group: text.work, label: text.undo, keys: ["Mod", "Z"] },
  { id: "changes", group: text.right, label: text.changes, keys: ["Mod", "D"] },
  { id: "terminal", group: text.right, label: text.terminal, keys: ["Mod", "J"] },
  { id: "sidebar", group: text.right, label: text.sideClose, keys: ["Mod", "B"] },
] as const;
export type ShortcutId = (typeof shortcuts)[number]["id"];
export function shortcutKeys(id: ShortcutId, mac: boolean) {
  const symbols: Record<string, string> = {
    Mod: mac ? "⌘" : "Ctrl",
    Enter: "↵",
    Escape: "Esc",
    ArrowUp: "↑",
  };
  return shortcuts.find((row) => row.id === id)?.keys.map((k) => symbols[k] ?? k) ?? [];
}
export function matchesShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  id: ShortcutId,
  mac: boolean,
) {
  const keys: readonly string[] = shortcuts.find((row) => row.id === id)?.keys ?? [];
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (
    (mac ? e.ctrlKey : e.metaKey) ||
    e.shiftKey ||
    mod !== keys.includes("Mod") ||
    e.altKey !== keys.includes("Alt")
  )
    return false;
  const key = keys.at(-1);
  return (
    e.key.toUpperCase() === key?.toUpperCase() ||
    (!!key && /^[A-Z]$/.test(key) && e.code === `Key${key}`)
  );
}
