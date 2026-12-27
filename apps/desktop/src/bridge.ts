import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  type AppSettings,
  type Handlers,
  type Request,
  type Response,
  ServiceError,
  type ShellApi,
  ToolsApi,
} from "@olivercode/contracts";
import {
  app,
  type BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  shell,
} from "electron";
import type { Host } from "./host.ts";
import { home } from "./pages.ts";
import { fileTarget, inside, localPath, saveName, selectedFolder, webAddress } from "./policy.ts";
import type { createPreview } from "./preview.ts";
import type { LocalLog } from "./storage.ts";
import type { createSystem } from "./system.ts";
import { text } from "./text.ts";
import type { Grants } from "./transport.ts";
import { titleBar } from "./window-state.ts";
import { type Call, channel, errorCode, FilePath, invoke, respond } from "./wire.ts";

interface Options {
  win: BrowserWindow;
  dataDir: string;
  host: Host;
  system: ReturnType<typeof createSystem>;
  preview: ReturnType<typeof createPreview>;
  log: LocalLog;
  settings(): AppSettings;
  quit(): void;
  quitSheet(shown: boolean): void;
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
  const folders = new Set<string>();
  const scratch = new Set<string>();
  const files = new Set<string>();
  const saves = new Set<string>();
  const ok = { ok: true } as const;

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
    if (inside(dataDir, chosen) || !(await lstat(chosen)).isFile())
      throw new ServiceError("invalid_file");
    files.add(chosen);
    return chosen;
  }

  const handlers: Handlers<typeof ShellApi> = {
    async info() {
      const platform =
        process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";
      return { version: app.getVersion(), platform, titleBar, homeDir: app.getPath("home") };
    },
    async pickFolder() {
      const result = await dialog.showOpenDialog(win, {
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return { path: null };
      const path = await selectedFolder(result.filePaths[0], dataDir, true);
      folders.add(path);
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
      return { paths };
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
    ...preview.handlers,
  };

  async function fromPicker(path: string, folder = false) {
    if (!(files.has(path) || (folder && folders.has(path))) || (await realpath(path)) !== path)
      throw new ServiceError("file_not_selected");
  }
  async function tools(call: Call) {
    if (call.method === "inspect")
      await fromPicker(ToolsApi.methods.inspect.input.parse(call.input).source, true);
    if (call.method === "save") {
      for (const file of ToolsApi.methods.save.input.parse(call.input).addFiles)
        await fromPicker(file.source);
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

  async function dispatch(call: Call) {
    if (call.service === "shell") return invoke(handlers, call);
    if (call.service === "settings" && call.method === "set") {
      const { launchAtLogin } = call.input as { launchAtLogin?: unknown };
      if (typeof launchAtLogin === "boolean" && launchAtLogin !== options.settings().launchAtLogin)
        return changeLogin(call, launchAtLogin);
    }
    const grants: Grants = {};
    if (call.service === "engine") {
      const input = call.input as Request;
      if ("attachments" in input) {
        for (const item of input.attachments ?? []) {
          if (item.type === "file" && isAbsolute(item.path)) {
            await fromPicker(item.path);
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
    const result = await host.call(call, grants);
    if (grants.folder && (call.input as Request).type === "trust") {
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
      const value = await grantFile(FilePath.parse(raw));
      return { ok: true, value };
    } catch (error) {
      const code = errorCode(error);
      void log.rejected({ service: "shell", method: "pathForFile" }, code);
      return { ok: false, code };
    }
  });
  ipcMain.handle(channel.call, async (event, raw: unknown) => {
    if (!ours(event) || !options.accepting()) return { ok: false, code: "access_denied" };
    const reply = await respond(raw, dispatch);
    if (!reply.ok) void log.rejected(raw, reply.code);
    else {
      const receipt = reply.value as Partial<Extract<Response, { type: "receipt" }>> | null;
      if (receipt?.type === "receipt" && receipt.status === "failed")
        void log.rejected(raw, receipt.error ?? "operation_failed");
    }
    return reply;
  });
  ipcMain.on(channel.layer, (event, blocked: unknown, quit: unknown) => {
    if (!ours(event) || typeof blocked !== "boolean" || typeof quit !== "boolean") return;
    preview.layer(blocked);
    options.quitSheet(blocked && quit);
  });
  win.webContents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    folders.clear();
    scratch.clear();
    files.clear();
    saves.clear();
    preview.layer(true);
    preview.close();
  });
}
