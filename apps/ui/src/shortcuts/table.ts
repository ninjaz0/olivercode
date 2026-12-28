import { o } from "../app/organize/text.ts";
import { text } from "../app/text.ts";
import { flow } from "../app/workflows.ts";
import { shot } from "../capture/text.ts";
import { words } from "../composer/text.ts";
import { keyText as k } from "./text.ts";

// Intersections of these bits are contexts where two bindings could compete.
// A new-task send and an approval can use the same chord, but cannot both fire.
const fresh = 1,
  task = 2,
  usage = 4,
  editor = 8,
  board = 16,
  approval = 32,
  sidebar = 64,
  terminalPanel = 128;
const global = 255,
  compose = fresh | task,
  work = task | approval | editor;
function row<I extends string>(id: I, label: string, group: string, chord = "", scope = global) {
  return { id, label, group, keys: chord ? chord.split("+") : [], scope };
}
const common = text.common,
  doing = text.work,
  right = text.right;
export const termActions = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map(
  (n) => `termAction${n}` as const,
);
export const formatShortcuts = [
  ["bold", "formatBold", "Mod+Shift+B"],
  ["italic", "formatItalic", "Mod+Alt+I"],
  ["code", "formatCode", "Mod+`"],
  ["heading", "formatHeading", "Mod+Alt+1"],
  ["bullets", "formatBullets", "Mod+Shift+8"],
  ["numbers", "formatNumbers", "Mod+Shift+7"],
  ["quote", "formatQuote", "Mod+Shift+."],
  ["fence", "formatFence", "Mod+Shift+K"],
] as const;
export const shortcuts = [
  row("new", text.newTask, common, "Mod+N"),
  row("scratch", text.scratch, common, "Mod+Alt+N"),
  row("background", text.background, common, "Mod+Enter", fresh),
  row("search", text.search, common, "Mod+K"),
  row("projects", o.projectSearch, common, "Mod+P"),
  row("recentTasks", o.recentTasks, common, "Mod+E"),
  row("copyTaskLink", o.copyLink, doing, "Mod+Shift+L", work),
  row("copyPullLink", o.copyPull, doing, "Mod+Alt+L", work),
  row("find", text.find, common, "Mod+F", work),
  row("task", text.task, common, "Mod+1"),
  row("board", text.board, common, "Mod+2"),
  row("tools", text.tools, common, "Mod+3"),
  row("auto", k.auto, common, "Mod+4"),
  row("previous", k.previous, common, "Ctrl+Shift+Tab"),
  row("next", k.next, common, "Ctrl+Tab"),
  row("back", k.back, common, "Mod+["),
  row("forward", k.forward, common, "Mod+]"),
  row("settings", text.settings, common, "Mod+,"),
  row("appearance", k.appearance, common),
  row("cycle", k.cycle, common),
  row("themeEditor", k.edit, common),
  row("allow", text.allow, doing, "Mod+Enter", approval),
  row("stop", text.stop, doing, "Escape", work),
  row("send", k.send, doing, "Enter", compose | board),
  row("alternate", k.alternate, doing, "Mod+Shift+Enter", task),
  row("stash", text.stash, doing, "Mod+S", compose | approval),
  row("promptHistory", flow.history, doing, "ArrowUp", compose | approval),
  row("acceptSuggestion", flow.acceptLabel, doing, "Tab", compose | approval),
  ...formatShortcuts.map(([style, id, chord]) =>
    row(id, words.styles[style][1], words.format, chord, compose | approval),
  ),
  row("capture", shot.label, doing, "Mod+Shift+G", compose | approval),
  row("voice", k.voice, doing, "Mod+Shift+D", compose | approval),
  row("model", k.model, doing, "Mod+Shift+M", compose | approval),
  row("prevAgent", k.prevAgent, doing, "", compose | approval),
  row("nextAgent", k.nextAgent, doing, "", compose | approval),
  row("effortUp", k.effortUp, doing, "", compose | approval),
  row("effortDown", k.effortDown, doing, "", compose | approval),
  row("effort", k.effort, doing, "Mod+Shift+E", compose | approval),
  row("permission", k.permission, doing, "Mod+Shift+A", compose | approval),
  row("selectComputer", "选择电脑", doing, "", fresh),
  row("nextComputer", "轮换电脑", doing, "", fresh),
  row("folder", k.folder, doing, "", fresh),
  row("branch", k.branch, doing, "", fresh),
  row("workspace", k.workspace, doing, "Mod+Shift+X", fresh),
  row("plan", k.plan, doing, "Mod+Shift+P", compose | approval),
  row("multi", k.multi, doing, "", fresh),
  row("attach", k.attach, doing, "", compose | approval),
  row("side", k.side, doing, "Mod+Shift+I", work),
  row("quote", k.quote, doing, "", work),
  row("sendQueued", k.sendQueued, doing, "", task | approval),
  row("editQueued", text.editQueued, doing, "Alt+ArrowUp", task | approval),
  row("settle", text.settle, doing, "", work),
  row("pin", k.pin, doing, "", work),
  row("read", k.read, doing, "", work),
  row("prevTurn", k.prevTurn, doing, "Alt+ArrowUp", work),
  row("nextTurn", k.nextTurn, doing, "Alt+ArrowDown", work),
  row("lastTurn", k.lastTurn, doing, "Alt+End", work),
  row("orderUp", flow.orderUp, doing, "Alt+Shift+ArrowUp", sidebar),
  row("orderDown", flow.orderDown, doing, "Alt+Shift+ArrowDown", sidebar),
  row("rename", k.rename, doing, "F2", sidebar),
  row("remove", k.remove, doing, "Delete", sidebar),
  row("undo", text.undo, doing, "Mod+Z"),
  row("changes", text.changes, right, "Mod+D", work),
  row("terminal", text.terminal, right, "Mod+J", work),
  row("files", k.files, right, "", work),
  row("webAddress", k.webAddress, right, "", work),
  row("webReload", k.webReload, right, "", work),
  row("openEditor", k.openEditor, right, "", work),
  row("web", k.web, right, "", work),
  row("right", k.right, right, "", work),
  row("close", k.close, right, "Mod+W", work),
  row("reopen", k.reopen, right, "Mod+Shift+T", work),
  row("expand", k.expand, right, "", work),
  row("sidebar", text.sideClose, right, "Mod+B"),
  row("focus", k.focus, right, "F6"),
  row("reverse", k.reverse, right, "Shift+F6"),
  row("saveFile", k.saveFile, right, "Mod+S", editor),
  // Captured only inside the full terminal panel, before the shell handles input.
  row("termNew", k.termNew, k.termGroup, "Mod+Shift+T", terminalPanel),
  row("termVertical", k.termVertical, k.termGroup, "Mod+Shift+O", terminalPanel),
  row("termSplit", k.termSplit, k.termGroup, "Mod+Shift+E", terminalPanel),
  row("termClose", k.termClose, k.termGroup, "Mod+Shift+W", terminalPanel),
  row("termPrev", k.termPrev, k.termGroup, "Mod+Shift+PageUp", terminalPanel),
  row("termNext", k.termNext, k.termGroup, "Mod+Shift+PageDown", terminalPanel),
  row("termFind", k.termFind, k.termGroup, "Mod+F", terminalPanel),
  row("termPageUp", k.termPageUp, k.termGroup, "Shift+PageUp", terminalPanel),
  row("termPageDown", k.termPageDown, k.termGroup, "Shift+PageDown", terminalPanel),
  row("termTop", k.termTop, k.termGroup, "Shift+Home", terminalPanel),
  row("termBottom", k.termBottom, k.termGroup, "Shift+End", terminalPanel),
  ...termActions.map((id, i) =>
    row(id, k.termAction(i + 1), k.termGroup, `Alt+${i + 1}`, terminalPanel),
  ),
  row("usage", k.openUsage, k.usage, "Mod+U"),
  row("cost", k.cost, k.usage, "C", usage),
  row("tokens", k.tokens, k.usage, "T", usage),
  row("quota", k.quota, k.usage, "L", usage),
  row("period1", k.period1, k.usage, "", usage),
  row("period14", k.period14, k.usage, "", usage),
  row("period7", k.period7, k.usage, "", usage),
  row("period30", k.period30, k.usage, "", usage),
  row("period90", k.period90, k.usage, "", usage),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    row(`jump${n}` as const, k.jump(n), k.jumpGroup),
  ),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    row(`model${n}` as const, k.modelN(n), k.modelGroup, "", compose | approval),
  ),
];
export type Command = (typeof shortcuts)[number];
export type ShortcutId = Command["id"];
export const byId = new Map<string, Command>(shortcuts.map((row) => [row.id, row]));
export function overlaps(a: Command, b: Command) {
  if (a.id === b.id) return false;
  // Queue editing is local to the prompt. Conversation jumps exclude inputs.
  if (
    (a.id === "editQueued" && b.id === "prevTurn") ||
    (b.id === "editQueued" && a.id === "prevTurn")
  )
    return false;
  if ((a.scope === sidebar || b.scope === sidebar) && a.scope !== global && b.scope !== global) {
    // A focused sidebar row also receives task actions and usage navigation.
    const other = a.scope === sidebar ? b : a;
    return other.scope !== editor && other.scope !== terminalPanel;
  }
  return (a.scope & b.scope) !== 0;
}
