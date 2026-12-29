import { type AppClient, AppSettings, type ForgeSite } from "@olivercode/contracts";
import { go, type Panel, type Route } from "../app/route.ts";
import { draftFor } from "../composer/draft.ts";
import { words } from "../composer/text.ts";
import { t } from "../pages/task/text.ts";
import { appearanceMock } from "./appearance.ts";
import { balancesMock } from "./balances.ts";
import { mockComputers } from "./computers.ts";
import { connectMock } from "./connect.ts";
import { helpersMock } from "./delegates.ts";
import { MockEngine } from "./engine.ts";
import { filesMock } from "./files.ts";
import { flowsMock } from "./flows.ts";
import { forgeBranch, forgeMock } from "./forge.ts";
import { gitMock } from "./git.ts";
import { healthMock } from "./health.ts";
import { issuesMock } from "./issues.ts";
import { localMock } from "./local.ts";
import { outsideMock } from "./outside.ts";
import { remoteMock } from "./remote.ts";
import { schedulesMock } from "./schedules.ts";
import { setupMock } from "./setup.ts";
import { shellMock } from "./shell.ts";
import { speechMock } from "./speech.ts";
import { terminalMock } from "./terminal.ts";
import { textMock } from "./text.ts";
import { toolsMock } from "./tools.ts";
import { usageService } from "./usage.ts";
import { vaultsMock } from "./vaults.ts";

export function sceneRoute(scene: string, mac = false): Route | undefined {
  if (scene === "pair") return { page: "settings", section: "remote" };
  if (scene === "tdev") return { page: "task", taskId: "done", panel: "devices" };
  if (scene === "tpr" || scene === "prcommit")
    return { page: "task", taskId: "done", panel: scene === "tpr" ? "pr" : undefined };
  if (["pr", "prcode", "prck", "prmg", "prgd"].includes(scene))
    return {
      page: "pr",
      taskId: "form",
      number: scene === "prck" ? 39 : scene === "prmg" || scene === "prcode" ? 41 : 42,
      tab:
        scene === "prcode"
          ? "files"
          : scene === "prck"
            ? "checks"
            : scene === "prgd"
              ? "guide"
              : "summary",
      merge: scene === "prmg",
    };
  if (scene === "math") return { page: "task", taskId: "math" };
  if (scene === "toolapp") return { page: "task", taskId: "toolapp" };
  if (scene === "html") return { page: "task", taskId: "sales" };
  if (scene === "helper-board") return { page: "board" };
  if (scene === "team" || scene === "tsub" || scene === "helper-approval")
    return { page: "task", taskId: "team", panel: scene === "tsub" ? "helpers" : undefined };
  if (scene === "secret") return { page: "task", taskId: "form" };
  if (scene === "batch" || scene === "batchd" || scene === "batchs")
    return {
      page: "batch",
      batchId: "winter",
      view: scene === "batchs" ? "say" : scene === "batchd" ? "diff" : undefined,
    };
  if (scene === "cpback") return { page: "task", taskId: "done", open: "putBack" };
  if (scene === "multi" || scene === "wtp")
    return {
      page: "new",
      projectDir: mac ? "/文稿/咖啡店网站" : "D:\\咖啡店网站",
      text: scene === "multi" ? words.multiExample : undefined,
    };
  if (scene === "iss") return { page: "issues" };
  if (scene === "tlink") return { page: "task", taskId: "menu", panel: "issues" };
  if (scene === "tside") return { page: "task", taskId: "form", panel: "side" };
  if (scene === "popswap") return { page: "task", taskId: "form", open: "swap" };
  if (scene === "find") return { page: "task", taskId: "done", search: t.findExample };
  if (scene === "rewind" || scene === "undo") return { page: "task", taskId: "done", open: scene };
  if (scene === "saic" || scene === "addai" || scene === "sfind")
    return { page: "settings", section: scene };
  const panel: Record<string, Panel> = {
    diff: "changes",
    split: "changes",
    note: "changes",
    web: "web",
    webai: "web",
    files: "files",
    term: "terminal",
    tsplit: "terminal",
  };
  if (Object.hasOwn(panel, scene))
    return {
      page: "task",
      taskId: scene === "webai" ? "form" : "done",
      panel: panel[scene],
      path: scene === "files" ? "脚本/价目.js" : undefined,
    };
  const tasks: Record<string, string[]> = {
    form: [
      "backup",
      "copying",
      "recording",
      "backup-timeout",
      "backup-repeated",
      "backup-too-large",
      "backup-user",
      "run",
      "steer",
      "stopped",
      "limit",
      "failed",
      "lost",
      "group",
      "folders",
      "sel",
      "popwait",
      "quota",
      "search",
      "ctx",
    ],
    inv: ["approve", "vague", "wake"],
    ppt: ["ask"],
    book: ["paused", "signin"],
    menu: ["queue"],
    plan: ["plan"],
    team: ["team", "stuck", "goal-paused", "goal-limit"],
    done: [
      "commit",
      "done",
      "no-backup",
      "trimmed",
      "read",
      "cpdone",
      "cpok",
      "micget",
      "micdl",
      "recover",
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
  if (["clone", "newproj", "empty", "new", "trust", "popai", "imp"].includes(scene))
    return { page: "new" };
  if (["board", "board3", "boardnew", "boardempty"].includes(scene)) return { page: "board" };
  if (scene === "flow" || scene === "jobhk")
    return { page: "auto", flows: true, hook: scene === "jobhk" };
  if (scene === "auto" || scene === "jobed") return { page: "auto" };
  if (scene === "wrap") return { page: "usage", review: true };
  if (scene === "use" || scene === "uset" || scene === "usel")
    return {
      page: "usage",
      tab: scene === "use" ? "cost" : scene === "uset" ? "tokens" : "quota",
    };
  if (["tools", "toolp", "tooled", "toolnew", "timp", "timp2"].includes(scene))
    return { page: "tools" };
  if (/^s(ai|aic|gen|look|perm|back|keys|about|find|_\w+)$/.test(scene)) {
    const section = scene === "sgen" ? "general" : scene.replace(/^s_?/, "");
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
      : sceneRoute(scene, params.get("os") === "mac");
  if (route) go(route);
  const theme = params.get("theme");
  let settings = AppSettings.parse({
    textModels: params.has("suggest") ? { suggestion: { mode: "cheap" } } : {},
    snoozePresets: params.has("times")
      ? [{ presetId: "after", label: "下班前", days: 0, time: "17:30" }]
      : [],
    welcomed: scene !== "welcome",
    openAtLastPrompt: scene.startsWith("cp") ? false : undefined,
    theme: theme === "dark" || theme === "light" ? theme : "system",
    sidebar: { group: scene === "group" ? "group" : scene === "folders" ? "folder" : "progress" },
    diff: { layout: scene === "split" ? "split" : "unified" },
    board: {
      columns: scene === "board3" ? 3 : 2,
      taskIds:
        scene === "helper-board"
          ? ["team", "form", "inv", "done"]
          : scene.startsWith("batch")
            ? ["winter-a", "winter-b", "winter-c"]
            : scene === "boardempty"
              ? []
              : scene === "board3"
                ? ["form", "inv", "book", "ppt", "menu", "done"]
                : scene === "boardnew"
                  ? ["home", "inv", "book", "done"]
                  : ["form", "inv", "book", "done"],
    },
  });
  const listeners = new Set<(event: { type: "changed"; settings: AppSettings }) => void>();
  const text = textMock();
  const engine = new MockEngine(scene, params.get("os") === "mac", params.has("still"), {
    preferences: () => settings,
    writing: text.enabled,
    suggest: params.has("suggest"),
    slow: params.has("slow"),
    failure: params.get("failure"),
    noCompact: params.has("noCompact"),
    terminal: loginWindow,
    external: params.has("external"),
  });
  engine.copySettings = () => settings;
  const terminal = terminalMock({
    engine,
    defaults: () => settings.terminalActions ?? [],
    slow: params.has("slow"),
    failOnce: params.get("failure") === "login",
    signedIn: (id) => engine.signedIn(id),
  });
  for (const [taskId, projectDir] of engine.previews) {
    void terminal.create({
      taskId,
      projectDir,
      terminalId: crypto.randomUUID(),
      command: "npm run dev",
      cols: 80,
      rows: 24,
    });
  }
  const git = gitMock(params, forgeBranch(scene));
  const codeSites: ForgeSite[] = [];
  const client: AppClient = {
    engine,
    text,
    git,
    connect: connectMock(),
    vaults: vaultsMock(params),
    forge: forgeMock(params, git, engine, codeSites),
    appearance: appearanceMock(() => settings),
    ...helpersMock(engine.finishSecret.bind(engine)),
    files: filesMock(),
    usage: usageService(params),
    health: healthMock(params),
    computers: mockComputers(params),
    local: localMock(params),
    outside: outsideMock(),
    balances: balancesMock(),
    remote: remoteMock(params),
    terminal,
    tools: toolsMock(),
    setup: setupMock(engine),
    issues: issuesMock(engine, params, codeSites),
    schedules: schedulesMock(),
    flows: flowsMock(scene, params),
    speech: speechMock(() => settings.voice),
    shell: shellMock(terminal.openLoginLink),
    settings: {
      get: async () => structuredClone(settings),
      set: async (patch) => {
        const previous = settings;
        settings = AppSettings.parse({ ...settings, ...patch });
        engine.settingsChanged(previous, settings);
        for (const l of listeners) l({ type: "changed", settings: structuredClone(settings) });
        return structuredClone(settings);
      },
      subscribe: (l) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
    },
  };
  if (scene === "s_wt")
    client.shell.pickFolder = async () => ({
      path: params.get("os") === "mac" ? "/文稿/OliverCode/工作副本" : "D:\\OliverCode\\工作副本",
    });
  const draft = draftFor(client, route?.page === "task" ? route.taskId : undefined);
  if (scene === "wtp") draft.patch({ place: "copy", startMenu: "place" });
  if (scene === "multi")
    draft.patch({ place: "copy", multi: ["codex", "claude"], startMenu: "agent" });
  if (scene === "popmod" || scene === "popai") draft.patch({ startMenu: "agent" });
  if (scene === "popperm") draft.patch({ startMenu: "permission" });
  if (scene === "slash") draft.patch({ startMenu: "suggest" });
  return client;
}
