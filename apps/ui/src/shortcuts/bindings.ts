import { rescueChord } from "@olivercode/appearance";
import type { AppSettings, KeyMap } from "@olivercode/contracts";
import { byId, type Command, overlaps, type ShortcutId, shortcuts } from "./table.ts";

type KeyInput = Pick<
  KeyboardEvent,
  "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key" | "code"
> &
  Partial<Pick<KeyboardEvent, "isComposing" | "keyCode" | "repeat" | "getModifierState">>;
const modifiers = ["Ctrl", "Meta", "Alt", "Shift"];
export function chordOf(e: KeyInput) {
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    e.repeat ||
    e.key === "Dead" ||
    e.key === "Process" ||
    e.getModifierState?.("AltGraph")
  )
    return "";
  const punctuation: Record<string, string> = {
    Comma: ",",
    Period: ".",
    BracketLeft: "[",
    BracketRight: "]",
    Slash: "/",
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    Semicolon: ";",
    Quote: "'",
    Backslash: "\\",
    Space: "Space",
  };
  const key = /^(Key[A-Z]|Digit\d)$/.test(e.code)
    ? e.code.slice(-1)
    : (punctuation[e.code] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key));
  if (["Control", "Meta", "Shift", "Alt", "AltGraph", "Unidentified"].includes(key)) return "";
  return [e.ctrlKey && "Ctrl", e.metaKey && "Meta", e.altKey && "Alt", e.shiftKey && "Shift", key]
    .filter(Boolean)
    .join("+");
}
export function display(chord: string | null | undefined) {
  if (!chord) return [];
  const symbols: Record<string, string> = {
    Meta: "⌘",
    Enter: "↵",
    Escape: "Esc",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
  };
  return chord.split("+").map((v) => symbols[v] ?? v);
}
type Preferences = Pick<AppSettings, "shortcuts" | "sendKey">;
export function defaults(mac: boolean, sendKey: AppSettings["sendKey"] = "enter"): KeyMap {
  const mod = mac ? "Meta" : "Ctrl";
  const values: KeyMap = Object.fromEntries(
    shortcuts.map((c) => [c.id, c.keys.length ? c.keys.join("+").replace("Mod", mod) : null]),
  );
  if (sendKey === "mod_enter") {
    values.send = `${mod}+Enter`;
    values.background = `${mod}+Shift+Enter`;
  }
  return values;
}
export function problem(id: ShortcutId, chord: string, mac: boolean) {
  const mod = mac ? "Meta" : "Ctrl";
  const parts = chord.split("+");
  const key = parts.pop() ?? "";
  const list = modifiers.filter((k) => parts.includes(k));
  if (
    list.join("+") !== parts.join("+") ||
    parts.length !== list.length ||
    !/^(?:[A-Z0-9,./;='[\]\\`-]|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Tab|Enter|Escape|Delete|Space)$/.test(
      key,
    )
  )
    return "unsupported";
  if (chord === `${mod}+Q` || chord === "Alt+F4" || (chord === `${mod}+W` && id !== "close"))
    return "danger";
  if (
    (!mac && parts.includes("Meta")) ||
    (chord === "Meta+Shift+W" && id !== "termClose") ||
    (id.startsWith("term") && chord === "Ctrl+B") ||
    [
      rescueChord,
      "Ctrl+C",
      "Alt+Tab",
      "Alt+Space",
      "Ctrl+Alt+Delete",
      "Ctrl+Escape",
      "Ctrl+Shift+Escape",
      "Meta+Space",
      "Meta+Tab",
      "Meta+H",
      "Meta+M",
      "Meta+Alt+Escape",
      "Meta+Shift+Q",

      "Shift+Enter",
      "Shift+Tab",
      "Alt+Escape",
      "Ctrl+F4",
      "F5",
      "F11",
      "F12",
    ].includes(chord) ||
    ["A", "C", "X", "V", "Shift+V", "Y", "R", "Shift+R", "Shift+Z"].some(
      (v) => chord === `${mod}+${v}`,
    ) ||
    (chord === `${mod}+Z` && id !== "undo")
  )
    return "system";
  if (
    id === "allow" &&
    chord !== `${mod}+Enter` &&
    !(chord.startsWith(`${mod}+Shift+`) && /^[A-Z]$/.test(key))
  )
    return "approve";
  if ((key === "Escape" && id !== "stop") || (key === "Delete" && id !== "remove")) return "system";
  if (
    !parts.some((m) => m !== "Shift") &&
    !/^F\d+$/.test(key) &&
    chord !== "Shift+Space" &&
    !(
      id.startsWith("term") &&
      ["Shift+Home", "Shift+End", "Shift+PageUp", "Shift+PageDown"].includes(chord)
    ) &&
    !(id === "stop" && chord === "Escape") &&
    !(id === "send" && chord === "Enter") &&
    !(id === "promptHistory" && chord === "ArrowUp") &&
    !(id === "acceptSuggestion" && chord === "Tab") &&
    !(id === "remove" && chord === "Delete") &&
    !(byId.get(id)?.group === byId.get("cost")?.group && id !== "usage" && /^[A-Z0-9]$/.test(key))
  )
    return "unsupported";
  return;
}
export function conflicts(map: KeyMap, command: Command, chord: string | null) {
  return chord ? shortcuts.filter((row) => map[row.id] === chord && overlaps(row, command)) : [];
}
export function legal(map: KeyMap, mac: boolean) {
  return Object.entries(map).every(([id, key]) => {
    const row = byId.get(id);
    return row && (!key || (!problem(row.id, key, mac) && !conflicts(map, row, key).length));
  });
}
export function resolveBindings(mac: boolean, settings?: Preferences) {
  const base = defaults(mac, settings?.sendKey);
  const overrides = settings?.shortcuts?.[mac ? "mac" : "win"] ?? {};
  const next = { ...base, ...overrides };
  const valid = legal(next, mac);
  const map = valid ? next : base;
  return {
    mac,
    base,
    map,
    valid,
    keys: (id: ShortcutId) => display(map[id]),
    match: (e: KeyInput, id: ShortcutId) => !!map[id] && map[id] === chordOf(e),
  };
}
export function changes(base: KeyMap, next: KeyMap): KeyMap {
  return Object.fromEntries(Object.entries(next).filter(([id, key]) => key !== base[id]));
}
export function assign(
  map: KeyMap,
  command: Command,
  chord: string | null,
  mac: boolean,
  swap = false,
) {
  const next = { ...map };
  for (const conflict of conflicts(map, command, chord))
    next[conflict.id] = swap ? (map[command.id] ?? null) : null;
  next[command.id] = chord;
  return legal(next, mac) ? next : undefined;
}

// The two-choice setting changes the send pair. Keep an unrelated user
// binding for "send in the background" and surface any other displacement.
export function sendLayout(map: KeyMap, mac: boolean, mode: AppSettings["sendKey"]) {
  const before = defaults(mac, mode === "enter" ? "mod_enter" : "enter");
  const target = defaults(mac, mode);
  const next: KeyMap = { ...map, send: target.send ?? null };
  const moved = new Set<Command>();
  if (map.background === before.background || map.background === next.send)
    next.background = target.background ?? null;
  for (const id of ["send", "background"] as const) {
    const entry = byId.get(id);
    if (!entry) continue;
    for (const other of conflicts(next, entry, next[id] ?? null)) {
      next[other.id] = null;
      moved.add(other);
    }
  }
  return { next, moved: Array.from(moved) };
}
