import { resolveBindings } from "../shortcuts/bindings.ts";
import type { ShortcutId } from "../shortcuts/table.ts";

export { type ShortcutId, shortcuts } from "../shortcuts/table.ts";

// Stateless defaults also serve callers outside the mounted application.
const macKeys = resolveBindings(true);
const winKeys = resolveBindings(false);
export function shortcutKeys(id: ShortcutId, mac: boolean) {
  return (mac ? macKeys : winKeys).keys(id);
}
export function matchesShortcut(
  e: Parameters<typeof macKeys.match>[0],
  id: ShortcutId,
  mac: boolean,
) {
  return (mac ? macKeys : winKeys).match(e, id);
}
