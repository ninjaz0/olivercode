import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import {
  type AppSettings,
  ConnectApi,
  type ConnectPreview,
  type EngineRequest,
  FlowsApi,
  type Handlers,
  type Response,
  SchedulesApi,
  ServiceError,
  type SetupAgent,
  SetupApi,
  type ShellApi,
  ToolsApi,
} from "@olivercode/contracts";
import { allowMicrophone, permissionState } from "@olivercode/speech/permission";
import {
  app,
  type BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  safeStorage,
  shell,
  systemPreferences,
} from "electron";
import { checkAccess } from "../../host/src/limits.ts";
import { serviceManager, target } from "../../host/src/service.ts";
import { windowCapture } from "./capture.ts";
import { computerDownload } from "./computer-download.ts";
import { authorizeProgram, type TestedCommand } from "./consent.ts";
import { fileHandles } from "./fileHandles.ts";
import type { Host } from "./host.ts";
import { home } from "./pages.ts";
import { savePaste } from "./paste.ts";
import { fileTarget, inside, localPath, saveName, selectedFolder, webAddress } from "./policy.ts";
import type { createPreview } from "./preview.ts";
import { type promptInbox, windowsPrompts } from "./prompt-links.ts";
import { speechMain } from "./speechMain.ts";
import { atomic, type LocalLog } from "./storage.ts";
import type { createSystem } from "./system.ts";
import { userCommand } from "./terminal-command.ts";
import { text } from "./text.ts";
import { toolDocument } from "./tool-documents.ts";
import type { Grants } from "./transport.ts";
import { createVault } from "./vault.ts";
import { visualHandlers } from "./visual.ts";
import { titleBar } from "./window-state.ts";
import {
  type Call,
  channel,
  errorCode,
  FilePath,
  invoke,
  Layer,
  respond,
  secretCall,
} from "./wire.ts";

interface Options {
  network: Awaited<ReturnType<typeof import("./network/index.ts").networkService>>["handlers"];
  windows: import("./windows/index.ts").Windows;
  prompts: ReturnType<typeof promptInbox>;
  win: BrowserWindow;
  dataDir: string;
  host: Host;
  system: ReturnType<typeof createSystem>;
  preview: ReturnType<typeof createPreview>;
  devices: ReturnType<typeof import("@olivercode/devices").createDevices>;
  log: LocalLog;
  settings(): AppSettings;
  setRealAI(enabled: boolean): Promise<void>;
  transitionService(restart: boolean, change: () => Promise<void>): Promise<void>;
  quit(): void;
  quitReady(id: number, showing: boolean): void;
  quitSheet(shown: boolean, dirty: boolean): void;
  appearanceReady(): void;
  accepting(): boolean;
}

async function openEditor(path: string) {
  const mac = process.platform === "darwin";
  if (!mac && process.platform !== "win32") throw new ServiceError("editor_unavailable");
  const executable = mac
    ? "/usr/bin/open"
    : join(process.env.SystemRoot ?? "C:\\Windows", "System32", "notepad.exe");
  const args = mac ? ["-a", "/System/Applications/TextEdit.app", "--", path] : [path];
  const child = spawn(executable, args, { shell: false, stdio: "ignore", windowsHide: true });
  await once(child, "spawn");
  child.unref();
}

export function attachBridge(options: Options) {
  const { win, host, system, preview, log, dataDir } = options;
  const main = win.webContents;
  const available = (wc?: Electron.WebContents | null) =>
    options.accepting() && options.windows.visible(wc) && options.settings().voice.input;
  const capture = windowCapture(win, () => options.settings().capture, options.accepting);
  const display = (wc: Electron.WebContents | null, permission: string, frame: boolean) =>
    permission === "display-capture" && wc === main && frame && win.isFocused() && capture.armed();
  // Only the main window can redeem a one-shot choice. Voice also supports detached tasks.
  main.session.setPermissionCheckHandler(
    (wc, permission, origin, details) =>
      display(wc, permission, details.isMainFrame) ||
      (!!wc &&
        available(wc) &&
        allowMicrophone(
          wc,
          wc,
          home,
          wc.getURL(),
          permission,
          details,
          details.mediaType ? [details.mediaType] : undefined,
          origin,
        )),
  );
  main.session.setPermissionRequestHandler((wc, permission, answer, details) => {
    const request = details as Electron.MediaAccessPermissionRequest;
    answer(
      (display(wc, permission, request.isMainFrame) && !request.mediaTypes?.includes("audio")) ||
        (available(wc) &&
          allowMicrophone(wc, wc, home, wc.getURL(), permission, request, request.mediaTypes)),
    );
  });
  const audioFiles = new Set<string>();
  const voice = speechMain({
    root: dataDir,
    vault: createVault(dataDir, safeStorage),
    preferences: () => options.settings().voice,
    real: () => host.realAI,
    visible: () => options.accepting() && options.windows.visible(),
    call: (call, grants) => host.call(call, grants),
    confirm: async (message, detail) =>
      (
        await dialog.showMessageBox(win, {
          type: "question",
          message,
          detail,
          buttons: [text.cancel, text.allow],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        })
      ).response === 1,
    choose: async () => {
      const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
      return result.canceled ? undefined : result.filePaths[0];
    },
    save: () => save("录音", "wav"),
    grant: (path) => audioFiles.add(path),
  });
  const handles = fileHandles((call) => host.call(call));
  main.on("render-process-gone", handles.reset);
  main.on("destroyed", handles.reset);
  function stopRecording() {
    voice.reset();
    audioFiles.clear();
  }
  main.on("render-process-gone", stopRecording);
  win.on("hide", stopRecording);
  win.on("minimize", stopRecording);
  win.on("close", stopRecording);
  const folders = new Set<string>();
  const scratch = new Set<string>();
  const files = new Set<string>();
  const toolFolders = new Set<string>();
  const programs = new Set<string>();
  const saves = new Set<string>();
  let pending = 0;
  let switchingPage: number | undefined;
  const ok = { ok: true } as const;

  async function hold<T>(work: () => Promise<T>) {
    pending++;
    try {
      return await work();
    } finally {
      pending--;
    }
  }

  async function save(name: string, extension: string) {
    const result = await dialog.showSaveDialog(win, {
      defaultPath: saveName(name, extension),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (result.canceled || !result.filePath) return null;
    const path = localPath(result.filePath, true);
    if (!path.toLowerCase().endsWith(`.${extension.toLowerCase()}`) || inside(dataDir, path))
      throw new ServiceError("invalid_destination");
    return path;
  }

  async function grantFile(path: string, picked = false) {
    const chosen = localPath(await realpath(localPath(path, picked)), picked);
    if (inside(dataDir, chosen)) throw new ServiceError("invalid_file");
    const info = await lstat(chosen);
    if (!picked && info.isDirectory()) {
      toolFolders.add(await selectedFolder(chosen, dataDir));
      return chosen;
    }
    if (!info.isFile()) throw new ServiceError("invalid_file");
    files.add(chosen);
    if (picked) programs.add(chosen);
    return chosen;
  }

  const service = serviceManager(
    { ...target(dataDir, app.isPackaged), transition: options.transitionService },
    async () => host.attached,
  );
  const cli = app.isPackaged ? userCommand(app.getPath("home"), dataDir) : undefined;
  const links = windowsPrompts(app, process.platform, app.isPackaged, process.execPath);
  const visuals = visualHandlers(win, save);
  const handlers: Handlers<typeof ShellApi> = {
    ...options.network,
    ...capture.handlers,
    async prompt({ ack }) {
      const result = options.prompts.read(ack);
      if (result.item && "folder" in result.item) folders.add(result.item.folder);
      return result;
    },
    async terminalCommand() {
      return cli ? cli.status() : null;
    },
    async setTerminalCommand({ enabled }) {
      if (!cli) throw new ServiceError("unsupported");
      await cli.change(enabled);
      return ok;
    },
    async setPromptLinks({ enabled }) {
      if (!links) throw new ServiceError("unsupported");
      links.change(enabled);
      return ok;
    },
    async appearanceReady() {
      options.appearanceReady();
      return ok;
    },
    async exportPreferences(data) {
      const path = await save("bindings" in data ? "OliverCode-keys" : "OliverCode-theme", "json");
      if (path) await atomic(path, JSON.stringify(data, null, 2));
      return { saved: !!path };
    },
    async info() {
      const platform =
        process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";
      return {
        version: app.getVersion(),
        ...(links && { promptLinks: links.active() }),
        platform,
        titleBar,
        homeDir: app.getPath("home"),
        ...(app.isPackaged && { realAI: host.realAI }),
      };
    },
    async microphone({ ask }) {
      const state = await permissionState(
        process.platform,
        ask && available(),
        () => systemPreferences.getMediaAccessStatus("microphone"),
        () => systemPreferences.askForMediaAccess("microphone"),
      );
      return { state };
    },
    async openMicrophoneSettings() {
      if (process.platform === "win32") await shell.openExternal("ms-settings:privacy-microphone");
      else if (process.platform === "darwin")
        await shell.openExternal(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        );
      else throw new ServiceError("unsupported");
      return ok;
    },
    async pickFolder() {
      const result = await dialog.showOpenDialog(win, {
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return { path: null };
      const path = await selectedFolder(result.filePaths[0], dataDir, true);
      folders.add(path);
      toolFolders.add(path);
      return { path };
    },
    async pasteText({ text }) {
      const path = await savePaste(dataDir, text);
      files.add(path);
      return { path };
    },
    async pickFiles({ multiple, imagesOnly }) {
      const result = await dialog.showOpenDialog(win, {
        properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
        filters: imagesOnly
          ? [{ name: text.images, extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }]
          : [],
      });
      if (result.canceled) return { paths: [] };
      const paths: string[] = [];
      for (const path of result.filePaths) paths.push(await grantFile(path, true));
      return { paths, sizes: await Promise.all(paths.map(async (p) => (await lstat(p)).size)) };
    },
    async exportPlan({ markdown }) {
      const path = await save(text.markdownPlan, "md");
      if (path) await atomic(path, markdown);
      return { path };
    },
    async pickSave({ name, extension }) {
      const path = await save(name, extension);
      if (path) saves.add(path);
      return { path };
    },
    async openFile({ projectDir, path, with: mode }) {
      const project = (await host.call({
        service: "engine",
        method: "request",
        input: { type: "project", projectDir },
      })) as Response;
      if (project.type !== "project" || !project.trusted || project.projectDir !== projectDir)
        throw new ServiceError("untrusted_project");
      const target = await fileTarget(projectDir, path, mode);
      if (target.action === "folder") shell.showItemInFolder(target.path);
      else if (target.action === "editor") await openEditor(target.path);
      else if (await shell.openPath(target.path)) throw new ServiceError("open_failed");
      return ok;
    },
    async openUrl({ url }) {
      await shell.openExternal(webAddress(url));
      return ok;
    },
    async exportLogs() {
      const path = await save(text.logs, "txt");
      if (path) await log.export(path);
      return { path };
    },
    async setBadge({ waiting }) {
      system.setBadge(waiting);
      return ok;
    },
    async notify({ taskId, title, body }) {
      system.notify(taskId, title, body);
      return ok;
    },
    async quit() {
      options.quit();
      return ok;
    },
    async setRealAI({ enabled }) {
      if (switchingPage !== undefined) throw new ServiceError("busy");
      switchingPage = navigation;
      try {
        await options.setRealAI(enabled);
        return ok;
      } finally {
        switchingPage = undefined;
      }
    },
    ...preview.handlers,
    ...options.devices.handlers,
    ...visuals,
    async previewRecordFinish(ticket) {
      const result = await preview.handlers.previewRecordFinish(ticket);
      if ("path" in result && result.path) files.add(result.path);
      return result;
    },
  };

  async function fromPicker(path: string, folder = false) {
    if (!(files.has(path) || (folder && toolFolders.has(path))) || (await realpath(path)) !== path)
      throw new ServiceError("file_not_selected");
  }
  async function tools(call: Call) {
    if (call.method === "inspect")
      await fromPicker(ToolsApi.methods.inspect.input.parse(call.input).source, true);
    if (call.method === "save") {
      for (const file of ToolsApi.methods.save.input.parse(call.input).addFiles)
        await fromPicker(file.source, true);
    }
    if (call.method === "export") {
      const { target } = ToolsApi.methods.export.input.parse(call.input);
      if (!saves.delete(target) || !target.toLowerCase().endsWith(".octool"))
        throw new ServiceError("file_not_selected");
    }
  }

  async function changeLogin(call: Call, enabled: boolean) {
    // A development build must never register the shared Electron binary.
    if (!app.isPackaged || process.platform === "linux")
      throw new ServiceError("login_item_unavailable");
    if (
      enabled &&
      (
        await dialog.showMessageBox(win, {
          message: text.loginStart,
          buttons: [text.cancel, text.allow],
          cancelId: 0,
          defaultId: 0,
        })
      ).response !== 1
    )
      throw new ServiceError("cancelled");
    const before = app.getLoginItemSettings().openAtLogin;
    try {
      app.setLoginItemSettings({ openAtLogin: enabled });
      if (app.getLoginItemSettings().openAtLogin !== enabled)
        throw new ServiceError("login_item_failed");
      return await host.call(call);
    } catch (error) {
      app.setLoginItemSettings({ openAtLogin: before });
      throw error;
    }
  }

  let askingTrust = false;
  async function confirmFolder(dir: string) {
    // Never probe a path supplied by the page before consent, especially UNC.
    localPath(dir);
    if (askingTrust) throw new ServiceError("busy");
    askingTrust = true;
    try {
      const result = await dialog.showMessageBox(win, {
        type: "warning",
        message: text.trust,
        detail: [text.trustDetail, dir].join("\n\n"),
        buttons: [text.cancel, text.trustAction],
        cancelId: 0,
        defaultId: 0,
      });
      if (result.response !== 1) throw new ServiceError("cancelled");
      if ((await selectedFolder(dir, dataDir)) !== dir) throw new ServiceError("folder_changed");
    } finally {
      askingTrust = false;
    }
  }

  let configuring = false;
  let tested: TestedCommand | undefined;
  let navigation = 0;
  async function setup(call: Call) {
    const exclusive = [
      "configure",
      "install",
      "test",
      "testModel",
      "addAccount",
      "addCustom",
      "removeCustom",
    ].includes(call.method);
    if (exclusive && configuring) throw new ServiceError("busy");
    const page = navigation;
    const previous = tested;
    if (exclusive) {
      configuring = true;
      tested = undefined;
    }
    try {
      const grants: Grants = {};
      const draft = await authorizeProgram(call, {
        async automaticUpdates() {
          const result = await host.call({ service: "setup", method: "status", input: {} });
          return !!SetupApi.methods.status.output.parse(result).updates?.automatic;
        },
        approvedArguments() {
          grants.argumentsConfirmed = true;
        },
        async impact(agentId) {
          if (!host.realAI) return [];
          const impact = SetupApi.methods.loginImpact.output.parse(
            await host.call({ service: "setup", method: "loginImpact", input: { agentId } }),
          );
          grants.login = impact;
          return impact.tasks.map((t) => t.title || "未命名任务");
        },
        tested: previous,
        async status() {
          const result = (await host.call({ service: "setup", method: "status", input: {} })) as {
            agents: SetupAgent[];
          };
          return result.agents;
        },
        async plan(agentId, planId) {
          return (await host.call({
            service: "setup",
            method: "installPlan",
            input: { agentId, planId },
          })) as { command: string; source: string };
        },
        async picked(path) {
          return (
            programs.has(path) && (await realpath(path)) === path && (await lstat(path)).isFile()
          );
        },
        async confirm(message, detail) {
          const result = await dialog.showMessageBox(win, {
            type: "warning",
            message,
            detail,
            buttons: [text.cancel, text.allow],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          return result.response === 1;
        },
      });
      if (!options.accepting() || page !== navigation) throw new ServiceError("engine_unavailable");
      const result = await host.call(call, grants);
      if (draft && page === navigation && (result as { ok: boolean }).ok) tested = draft;
      return result;
    } finally {
      if (exclusive) configuring = false;
    }
  }

  const plans = new Map<string, ConnectPreview>();
  async function connect(call: Call) {
    const api = ConnectApi.methods;
    const page = navigation;
    const ask = async (message: string, detail: string) => {
      const result = await dialog.showMessageBox(win, {
        type: "warning",
        message,
        detail,
        buttons: [text.cancel, text.allow],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (result.response !== 1 || page !== navigation || !options.accepting())
        throw new ServiceError("cancelled");
    };
    if (call.method === "preview") {
      const preview = api.preview.output.parse(await host.call(call));
      if (page !== navigation) throw new ServiceError("cancelled");
      if (plans.size >= 24) plans.delete(plans.keys().next().value ?? "");
      plans.set(preview.planId, preview);
      return preview;
    }
    if (call.method === "save") {
      const { planId } = api.save.input.parse(call.input);
      const plan = plans.get(planId);
      plans.delete(planId);
      if (!plan || plan.expiresAt <= Date.now()) throw new ServiceError("plan_expired");
      const { target, fields, name, start } = plan.draft;
      await ask(
        "允许使用这个外接工具？",
        [
          name,
          target.kind === "local"
            ? [plan.executable, ...target.args].map((v) => JSON.stringify(v)).join(" ")
            : target.url,
          target.kind === "local"
            ? "这个程序以你的身份运行，可以读写文件或联网。"
            : target.oauth &&
              [
                target.oauth.issuer,
                target.oauth.authorize,
                target.oauth.token,
                target.oauth.clientId,
                target.oauth.scope,
              ]
                .filter(Boolean)
                .join("\n"),
          fields.map((f) => `${f.name} ← ${f.variable ?? "单独保存的值"}`).join("\n"),
          start === "session" ? "每次对话启用时启动" : "用时启动",
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    }
    if (call.method === "discover")
      await ask(
        "查找已有的外接工具？",
        "列出来源、程序名、参数和网址路径。疑似密钥会留空，变量和请求头只保留名称。请逐个检查后再添加。",
      );
    if (call.method === "preferences" && api.preferences.input.parse(call.input).scanHome) {
      const status = api.status.output.parse(
        await host.call({ service: "connect", method: "status", input: {} }),
      );
      if (!status.preferences.scanHome)
        await ask("查找这台电脑上的技能？", "读取 AI 和插件的技能说明，供输入菜单使用。");
    }
    if (call.method === "addFolder") {
      const { folder } = api.addFolder.input.parse(call.input);
      if (!folders.has(folder)) throw new ServiceError("folder_not_selected");
      return host.call(call, { folder });
    }
    if (call.method === "showApp") {
      const { document, ...props } = api.showApp.output.parse(await host.call(call));
      if (!document || page !== navigation) throw new ServiceError("connect_expired");
      return { ...props, url: toolDocument(document) };
    }
    if (call.method === "appAction") {
      const input = api.appAction.input.parse(call.input);
      const { args, tool, ...key } = input;
      const detail = JSON.stringify(args, null, 2);
      if (Buffer.byteLength(detail) > 32 * 1024 || /[\p{Bidi_Control}]/u.test(detail))
        throw new ServiceError("connect_input");
      const info = api.showApp.output.parse(
        await host.call({ service: "connect", method: "showApp", input: { ...key, dark: false } }),
      );
      if (!info.live || info.tool !== tool || page !== navigation)
        throw new ServiceError("connect_expired");
      await ask(`允许「${info.server}」调用 ${tool}？`, detail);
      return host.call({ ...call, input });
    }
    if (call.method === "login") {
      const key = api.login.input.parse(call.input);
      const status = api.status.output.parse(
        await host.call({ service: "connect", method: "status", input: {} }),
      );
      const server = status.servers.find(
        (s) => s.serverId === key.serverId && s.version === key.version,
      );
      if (!server?.loginSite || server.draft.target.kind !== "url" || page !== navigation)
        throw new ServiceError("plan_expired");
      const from = new URL(server.draft.target.url).origin;
      const site = server.loginSite;
      if (site !== from)
        await ask(
          "要到这个网站登录吗？",
          `工具网站　${from}\n登录网站　${site}\n\n确认后会向登录网站登记或使用本机应用，并在浏览器打开登录页。`,
        );
      const { browser } = api.login.output.parse(
        await host.call({ ...call, input: { ...key, expectedSite: site } }),
      );
      if (!browser) return {};
      if (page !== navigation || new URL(browser).origin !== site)
        throw new ServiceError("cancelled");
      await shell.openExternal(webAddress(browser));
      return {};
    }
    return host.call(call);
  }

  async function dispatch(call: Call) {
    checkAccess(host.organization?.policy, call.service, call.method, call.input);
    if (call.service === "local" && ["plan", "apply", "status"].includes(call.method))
      return invoke(service, call);
    if (call.service === "connect") return connect(call);
    if (call.service === "shell") return invoke(handlers, call);
    if (call.service === "terminal" && call.method === "login" && !host.realAI)
      throw new ServiceError("simulation_only");
    if (call.service === "setup") return setup(call);
    if (call.service === "speech") return voice.dispatch(call);
    const grants: Grants = {};
    if (call.service === "flows" && call.method === "answer") {
      const { command } = FlowsApi.methods.answer.input.parse(call.input);
      if (command) {
        if (/[\p{Cc}\p{Bidi_Control}]/u.test(command.projectDir))
          throw new ServiceError("invalid_project");
        const page = navigation;
        const answer = await dialog.showMessageBox(win, {
          type: "warning",
          message: "允许工作流运行这条命令？",
          detail: [
            "命令可以改动文件或联网。选「以后都允许」后，这个工作流到这一步不再问，改了命令、换了文件夹或停用工作流会重新问。",
            "所在文件夹",
            command.projectDir,
            "完整命令",
            command.command,
          ].join("\n\n"),
          buttons: [text.cancel, "只这一次", "以后都允许"],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (answer.response < 1 || page !== navigation) throw new ServiceError("cancelled");
        grants.condition = { projectDir: command.projectDir, command: command.command };
        if (answer.response === 2) grants.remember = true;
      }
    }
    if (call.service === "schedules" && call.method === "save") {
      const {
        schedule: { condition, projectDir },
      } = SchedulesApi.methods.save.input.parse(call.input);
      if (condition) {
        if (/[\p{Cc}\p{Bidi_Control}]/u.test(projectDir)) throw new ServiceError("invalid_project");
        const page = navigation;
        const answer = await dialog.showMessageBox(win, {
          type: "warning",
          message: "允许每次开始前运行这条命令？",
          detail: [
            "命令可以修改文件。只有返回 0，才会让 AI 开始做。最多运行 60 秒。",
            "所在文件夹",
            projectDir,
            "条件命令",
            condition,
          ].join("\n\n"),
          buttons: [text.cancel, text.allow],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (answer.response !== 1 || page !== navigation) throw new ServiceError("cancelled");
        grants.condition = { command: condition, projectDir };
      }
    }
    if (call.service === "git" && (call.method === "clone" || call.method === "create")) {
      const { parent } = call.input as { parent: string };
      if (!folders.has(parent)) throw new ServiceError("folder_not_selected");
      grants.folder = parent;
    }
    const command = call.input as EngineRequest;
    if (
      host.realAI &&
      ((call.service === "engine" && (command.type === "login" || command.type === "logout")) ||
        (call.service === "terminal" && call.method === "login"))
    ) {
      const { agentId } = call.input as { agentId: string };
      const page = navigation;
      const impact = SetupApi.methods.loginImpact.output.parse(
        await host.call({ service: "setup", method: "loginImpact", input: { agentId } }),
      );
      if (
        impact.tasks.some((t) => t.busy) ||
        (command.type === "logout" && (impact.tasks.length || impact.agentIds.length > 1))
      ) {
        const list = impact.tasks.map(
          (t) => `${t.busy ? "进行中 · " : ""}${t.title || "未命名任务"}`,
        );
        const busy = impact.tasks.some((t) => t.busy);
        const answer = await dialog.showMessageBox(win, {
          type: "warning",
          message: busy
            ? "请先停止正在使用这个登录的任务"
            : command.type === "logout"
              ? "退出登录？"
              : "更换登录？",
          detail: [
            `可能影响 ${impact.agentIds.length} 个 AI。下次接着用原来的对话时会先征求你的同意。`,
            ...list,
          ].join("\n"),
          buttons: busy ? [text.cancel] : [text.cancel, text.allow],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (busy || answer.response !== 1) throw new ServiceError("cancelled");
      }
      if (page !== navigation || !options.accepting()) throw new ServiceError("engine_unavailable");
      grants.login = impact;
    }
    if (call.service === "engine") {
      const input = call.input as EngineRequest;
      if ("attachments" in input) {
        for (const item of input.attachments ?? []) {
          if (item.type === "file" && isAbsolute(item.path)) {
            if (audioFiles.has(item.path) || inside(join(dataDir, "voice-recordings"), item.path)) {
              await voice.validate(item.path);
              audioFiles.add(item.path);
            } else await fromPicker(item.path, true);
            const info = await lstat(item.path);
            if (info.isFile() && info.size > 50 * 1024 * 1024)
              throw new ServiceError("file_too_large");
            grants.files ??= [];
            grants.files.push(item.path);
          }
        }
      }
      if (input.type === "trust" || input.type === "project") {
        const dir = input.projectDir;
        if (scratch.has(dir) || folders.has(dir)) grants.folder = dir;
        else if (input.type === "trust") {
          // The worker recognizes previously trusted projects without touching
          // unknown paths. An imported, unselected project needs native consent.
          try {
            return await host.call(call);
          } catch (error) {
            if (!(error instanceof ServiceError) || error.code !== "folder_not_selected")
              throw error;
          }
          await confirmFolder(dir);
          grants.folder = dir;
        }
      }
    }
    if (call.service === "tools") await tools(call);
    if (!options.accepting()) throw new ServiceError("engine_unavailable");
    if (
      call.service === "files" &&
      ["openPreview", "readRange", "closePreview"].includes(call.method)
    )
      return handles.request(call);
    const result = await host.call(call, grants);
    if (call.service === "engine" && grants.files?.some((path) => audioFiles.has(path))) {
      const receipt = result as Response;
      const task =
        receipt.type === "receipt"
          ? (receipt.taskId ?? ("taskId" in command ? command.taskId : undefined))
          : undefined;
      if (task && receipt.type === "receipt" && ["accepted", "done"].includes(receipt.status))
        await voice.bind(grants.files, task).catch(() => {});
    }

    if (call.service === "git" && grants.folder) {
      const { projectDir } = result as { projectDir: string };
      if (
        dirname(projectDir) !== grants.folder ||
        (await selectedFolder(projectDir, dataDir)) !== projectDir
      )
        throw new ServiceError("folder_changed");
      folders.add(projectDir);
    }
    if (grants.folder && (call.input as EngineRequest).type === "trust") {
      folders.delete(grants.folder);
      scratch.delete(grants.folder);
    }
    if (call.service === "files" && call.method === "makeScratch") {
      const { projectDir } = result as { projectDir: string };
      if (!inside(join(dataDir, "scratch"), projectDir)) throw new ServiceError("invalid_project");
      scratch.add(projectDir);
    }
    return result;
  }

  function route(call: Call) {
    if (call.service === "shell" && call.method === "setRealAI") return dispatch(call);
    // Ordinary preferences are shared and the worker drains its write queue
    // on shutdown. Only changes to the OS login item need a native prompt.
    if (call.service === "settings") {
      const { launchAtLogin } = call.input as { launchAtLogin?: unknown };
      if (typeof launchAtLogin === "boolean" && launchAtLogin !== options.settings().launchAtLogin)
        return hold(() => changeLogin(call, launchAtLogin));
      return host.call(call);
    }
    if (call.service === "engine") {
      // Opening AI settings starts an inspection. It carries no picker
      // grants or task intent and Host.call pins it to the original worker.
      const input = call.input as EngineRequest;
      if (!("commandId" in input) || input.type === "inspect" || input.type === "refresh_quota")
        return dispatch(call);
    }
    return hold(() => dispatch(call));
  }

  function ours(event: IpcMainInvokeEvent | IpcMainEvent) {
    const frame = event.senderFrame;
    return (
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      frame &&
      frame === win.webContents.mainFrame &&
      frame.url === home
    );
  }
  ipcMain.handle(channel.file, async (event, raw: unknown) => {
    if (!ours(event) || !options.accepting()) return { ok: false, code: "access_denied" };
    try {
      const value = await hold(() => grantFile(FilePath.parse(raw)));
      return { ok: true, value };
    } catch (error) {
      const code = errorCode(error);
      void log.rejected({ service: "shell", method: "pathForFile" }, error);
      return { ok: false, code };
    }
  });
  // Card answers and tracker credentials are never passed to command logging or replay, even on rejection.
  ipcMain.handle(channel.secret, async (event, raw: unknown) => {
    if (!options.accepting()) return { ok: false, code: "access_denied" };
    return respond(raw, (call) => {
      if (!secretCall(call)) throw new ServiceError("invalid_service");
      if (call.service === "secrets") return options.windows.call(event, call, (c) => host.call(c));
      if (!ours(event)) throw new ServiceError("access_denied");
      if (call.service === "shell") return hold(() => invoke(options.network, call));
      if (call.service === "connect") return hold(() => connect(call));
      if (call.service === "computers" && call.method === "download")
        return hold(() => computerDownload(call.input, save, (c) => host.call(c)));
      return host.call(call);
    });
  });
  ipcMain.handle(channel.call, async (event, raw: unknown) => {
    if (!options.accepting()) return { ok: false, code: "access_denied" };
    if (secretCall(raw)) return { ok: false, code: "access_denied" };
    const scoped = (call: Call) => options.windows.call(event, call, route);
    // Even rejected requests can contain audio or a provider key. Keep them out of logging.
    if (raw && typeof raw === "object" && "service" in raw && raw.service === "speech")
      return respond(raw, scoped);
    const reply = await respond(raw, scoped);
    if (!reply.ok) void log.rejected(raw, new ServiceError(reply.code));
    else {
      const receipt = reply.value as Partial<Extract<Response, { type: "receipt" }>> | null;
      if (receipt?.type === "receipt" && receipt.status === "failed")
        void log.rejected(raw, new ServiceError(receipt.error ?? "operation_failed"));
    }
    return reply;
  });
  // A readiness reply can reach us before the ordinary layer report. Never
  // let the delayed dismissal of one sheet dismiss its replacement.
  let latest: Layer | undefined;
  function observe(event: IpcMainEvent, raw: unknown) {
    if (!ours(event)) return;
    const layer = Layer.safeParse(raw).data;
    if (!layer || (layer.quit && !layer.modal)) return;
    if (!latest || layer.revision > latest.revision) {
      latest = layer;
      preview.layer(layer.modal);
      options.quitSheet(layer.quit, layer.dirty);
    }
    return layer;
  }
  ipcMain.on(channel.layer, observe);
  ipcMain.on(channel.quit, (event, id: unknown, raw: unknown) => {
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return;
    const layer = observe(event, raw);
    if (layer) options.quitReady(id, layer.quit || !!latest?.quit);
  });
  win.webContents.on("did-navigate", () => {
    latest = undefined;
  });
  win.webContents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    stopRecording();
    handles.reset();
    folders.clear();
    scratch.clear();
    files.clear();
    toolFolders.clear();
    programs.clear();
    plans.clear();
    navigation++;
    tested = undefined;
    saves.clear();
    preview.layer(true);
    preview.close();
    options.devices.reset();
  });
  // No outstanding picker, native prompt, or validated call may carry a
  // grant from this document over to the replacement worker.
  return {
    voice,
    modal: () => !!latest?.modal,
    canSwitch: () => switchingPage === navigation && pending === 0,
  };
}
