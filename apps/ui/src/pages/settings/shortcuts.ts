import { shortcutLabels as names, words } from "./text.ts";

// Replace these fixtures with line 6's registration list at integration.
export interface Shortcut {
  id: string;
  group: string;
  label: string;
  keys: readonly string[];
}
export function shortcuts(mod: string): Shortcut[] {
  const row = (id: keyof typeof names, group: string, ...keys: string[]) => ({
    id,
    group,
    label: names[id],
    keys,
  });
  const { common, work, panel } = words;
  return [
    row("new", common, mod, "N"),
    row("scratch", common, mod, "Alt", "N"),
    row("background", common, mod, "↵"),
    row("search", common, mod, "K"),
    row("find", common, mod, "F"),
    row("task", common, mod, "1"),
    row("board", common, mod, "2"),
    row("tools", common, mod, "3"),
    row("settings", common, mod, ","),
    row("approve", work, mod, "↵"),
    row("stop", work, "Esc"),
    row("stash", work, mod, "S"),
    row("queue", work, "Alt", "↑"),
    row("undo", work, mod, "Z"),
    row("changes", panel, mod, "D"),
    row("terminal", panel, mod, "J"),
    row("sidebar", panel, mod, "B"),
  ];
}
