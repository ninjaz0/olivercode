import { type AppClient, AppSettings } from "@olivercode/contracts";
import { go, type Panel, type Route } from "../app/route.ts";
import { MockEngine } from "./engine.ts";
import { filesMock } from "./files.ts";
import { schedulesMock } from "./schedules.ts";
import { setupMock } from "./setup.ts";
import { shellMock } from "./shell.ts";
import { speechMock } from "./speech.ts";
import { terminalMock } from "./terminal.ts";
import { toolsMock } from "./tools.ts";

export function sceneRoute(scene: string): Route | undefined {
  const panel: Record<string, Panel> = {
    diff: "changes",
    split: "changes",
    note: "changes",
    web: "web",
    files: "files",
    term: "terminal",
    tsplit: "terminal",
  };
  if (Object.hasOwn(panel, scene))
    return {
      page: "task",
      taskId: "done",
      panel: panel[scene],
      path: scene === "files" ? "脚本/价目.js" : undefined,
    };
  const tasks: Record<string, string[]> = {
    form: [
      "backup",
      "run",
      "steer",
      "stopped",
      "limit",
      "failed",
      "lost",
      "popswap",
      "group",
      "folders",
      "sel",
      "popwait",
      "quota",
      "search",
      "ctx",
    ],
    inv: ["approve", "vague"],
    ppt: ["ask"],
    book: ["paused", "signin"],
    menu: ["queue"],
    done: [
      "done",
      "micget",
      "micdl",
      "find",
      "rewind",
      "recover",
      "undo",
      "undone",
      "popmod",
      "popperm",
      "boxes",
    ],
  };
  for (const [taskId, names] of Object.entries(tasks))
    if (names.includes(scene)) return { page: "task", taskId };
  if (scene === "welcome") return { page: "welcome" };
  if (scene === "slash") return { page: "new", text: "/" };
  if (["empty", "new", "trust", "popai", "imp"].includes(scene)) return { page: "new" };
  if (["board", "board3", "boardnew", "boardempty"].includes(scene)) return { page: "board" };
  if (scene === "auto" || scene === "jobed") return { page: "auto" };
  if (scene === "use" || scene === "uset" || scene === "usel")
    return {
      page: "usage",
      tab: scene === "use" ? "cost" : scene === "uset" ? "tokens" : "quota",
    };
  if (["tools", "toolp", "tooled", "toolnew", "timp", "timp2"].includes(scene))
    return { page: "tools" };
  if (/^s(ai|aic|gen|look|perm|back|keys|about|find|_\w+)$/.test(scene) || scene === "addai") {
    const section =
      scene === "sgen"
        ? "general"
        : scene === "saic" || scene === "addai"
          ? "ai"
          : scene.replace(/^s_?/, "");
    return { page: "settings", section };
  }
}
export function createMockClient(): AppClient {
  const params = new URLSearchParams(globalThis.location?.search);
  const scene = params.get("scene") ?? "";
  const loginWindow = params.has("terminal");
  const route =
    loginWindow && scene === "saic"
      ? ({ page: "settings", section: "ai/agent/claude" } as const)
      : sceneRoute(scene);
  if (route) go(route);
  const theme = params.get("theme");
  let settings = AppSettings.parse({
    welcomed: scene !== "welcome",
    theme: theme === "dark" || theme === "light" ? theme : "system",
    sidebar: { group: scene === "group" ? "group" : scene === "folders" ? "folder" : "progress" },
    diff: { layout: scene === "split" ? "split" : "unified" },
    board: {
      columns: scene === "board3" ? 3 : 2,
      taskIds:
        scene === "boardempty"
          ? []
          : scene === "board3"
            ? ["form", "inv", "book", "ppt", "menu", "done"]
            : scene === "boardnew"
              ? ["home", "inv", "book", "done"]
              : ["form", "inv", "book", "done"],
    },
  });
  const listeners = new Set<(event: { type: "changed"; settings: AppSettings }) => void>();
  const engine = new MockEngine(scene, params.get("os") === "mac", params.has("still"), {
    slow: params.has("slow"),
    failure: params.get("failure"),
    noCompact: params.has("noCompact"),
    terminal: loginWindow,
    external: params.has("external"),
  });
  const terminal = terminalMock({
    slow: params.has("slow"),
    failOnce: params.get("failure") === "login",
    signedIn: (id) => engine.signedIn(id),
  });
  return {
    engine,
    files: filesMock(),
    terminal,
    tools: toolsMock(),
    setup: setupMock(),
    schedules: schedulesMock(),
    speech: speechMock(),
    shell: shellMock(terminal.openLoginLink),
    settings: {
      get: async () => structuredClone(settings),
      set: async (patch) => {
        settings = AppSettings.parse({ ...settings, ...patch });
        for (const l of listeners) l({ type: "changed", settings: structuredClone(settings) });
        return structuredClone(settings);
      },
      subscribe: (l) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
    },
  };
}
