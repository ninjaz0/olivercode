import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type EngineEvent,
  HealthApi,
  ServiceError,
  type Task,
  TerminalApi,
  type TerminalInfo,
} from "@olivercode/contracts";
import {
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  type WebContents,
} from "electron";
import type { Host } from "../host.ts";
import { home, isolated, lockContents } from "../pages.ts";
import { type Call, channel, type Push } from "../wire.ts";
import { full, warn, watching } from "./policy.ts";
import { request, type State, type Target, windowChannel } from "./protocol.ts";
import { Scope } from "./scope.ts";

interface Owner {
  win: BrowserWindow;
  scope: Scope;
  route?: Target;
  pending?: Target;
  ready: boolean;
  saving?: { token: string; done: (ok: boolean) => void; promise: Promise<boolean> };
}
type Options = {
  win: BrowserWindow;
  active: () => boolean;
  host: () => Host;
  show: () => void;
  keys: (c: WebContents) => void;
};
function focus(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function trusted(win: BrowserWindow, event: IpcMainInvokeEvent) {
  return (
    !win.isDestroyed() &&
    win.webContents === event.sender &&
    !!event.senderFrame &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === home
  );
}
export function taskWindows(opts: Options) {
  const tasks = new Map<string, Task>();
  const sessions = new Map<string, TerminalInfo>();
  const owners = new Map<string, Owner>(),
    opening = new Set<string>();
  const ids = () => [...owners.keys()];
  const post = (win: BrowserWindow, msg: unknown) => {
    if (!win.isDestroyed() && win.webContents.getURL() === home)
      win.webContents.send(windowChannel, msg);
  };
  const announce = () => post(opts.win, { type: "owners", ids: ids() });
  const ownerFor = (e: IpcMainInvokeEvent) => [...owners.values()].find((o) => trusted(o.win, e));
  function navigate(route: Target) {
    if (route.page === "task" && route.citation) {
      const parent = tasks.get(route.citation.taskId)?.sideOf;
      if (parent) route = { ...route, taskId: parent, panel: "side" };
    }
    const owner = route.page === "task" ? owners.get(route.taskId) : undefined;
    if (owner && route.page === "task" && route.panel !== "web" && route.panel !== "devices") {
      if (owner.ready) focus(owner.win);
      // Focusing an existing window must leave its terminal or file tab intact.
      if (Object.keys(route).every((key) => key === "page" || key === "taskId")) return;
      if (owner.ready) post(owner.win, { type: "go", route });
      else owner.pending = route;
      return;
    }
    opts.show();
    post(opts.win, { type: "go", route });
  }
  async function collect(o: Owner) {
    if (o.saving) return o.saving.promise;
    if (!o.ready) return false;
    const token = randomUUID(),
      { resolve, promise } = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => {
      if (o.saving?.token === token) {
        o.saving = undefined;
        resolve(false);
      }
    }, 15000);
    o.saving = {
      token,
      promise,
      done(ok) {
        clearTimeout(timer);
        o.scope.voice.close();
        o.saving = undefined;
        resolve(ok);
        if (ok && !o.win.isDestroyed()) o.win.destroy();
      },
    };
    post(o.win, { type: "save", token });
    return promise;
  }
  // A stuck page or a full disk must never trap a window, or the whole app.
  async function leave(o: Owner) {
    if (o.win.isDestroyed() || (await collect(o)) || o.win.isDestroyed()) return true;
    if (o.ready) {
      const answer = await dialog.showMessageBox(o.win, {
        type: "warning",
        message: "这个窗口里的草稿没能保存，还要关闭吗？",
        detail: "关闭后，最后没保存的那一点文字会丢。任务、对话和文件都不受影响。",
        buttons: ["取消", "仍然关闭"],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return false;
    }
    if (!o.win.isDestroyed()) o.win.destroy();
    return true;
  }
  async function open(taskId: string, route?: Target): Promise<State["status"]> {
    const old = owners.get(taskId);
    if (old) {
      navigate({ page: "task", taskId });
      return "ok";
    }
    if (opening.has(taskId)) return "cancel";
    if (full(owners.size, opening.size)) return "limit";
    const task = tasks.get(taskId);
    if (!task || task.sideOf || task.delegate || task.box === "archived") return "failed";
    opening.add(taskId);
    let child: BrowserWindow | undefined;
    try {
      const reading = await opts
        .host()
        .call({ service: "health", method: "check", input: {} })
        .then((value) => HealthApi.methods.check.output.parse(value))
        .catch(() => undefined);
      if (warn(reading?.warnings)) {
        const answer = await dialog.showMessageBox(opts.win, {
          type: "warning",
          message: reading
            ? "可用内存较少，还要新开窗口吗？"
            : "无法读取内存状况，还要新开窗口吗？",
          detail: "独立窗口会额外占用内存。",
          buttons: ["取消", "继续打开"],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (answer.response !== 1) return "cancel";
      }
      if (!opts.active() || !tasks.has(taskId) || tasks.get(taskId)?.box === "archived")
        return "failed";
      const win = new BrowserWindow({
        width: 1120,
        height: 760,
        minWidth: 760,
        minHeight: 560,
        show: false,
        autoHideMenuBar: true,
        title: "OliverCode",
        webPreferences: { ...isolated, preload: join(__dirname, "preload.cjs") },
      });
      child = win;
      lockContents(win.webContents, () => false);
      opts.keys(win.webContents);
      const o: Owner = {
        win,
        scope: new Scope(taskId, tasks, sessions),
        ready: false,
        route:
          route?.page === "task" &&
          route.taskId === taskId &&
          route.panel !== "web" &&
          route.panel !== "devices"
            ? route
            : { page: "task", taskId },
      };
      owners.set(taskId, o);
      opening.delete(taskId);
      const timer = setTimeout(() => {
        if (!o.ready && !win.isDestroyed()) win.destroy();
      }, 20000);
      win.on("close", (e) => {
        e.preventDefault();
        void leave(o);
      });
      win.on("closed", () => {
        clearTimeout(timer);
        o.scope.voice.close();
        o.saving?.done(false);
        if (owners.get(taskId) !== o) return;
        owners.delete(taskId);
        announce();
      });
      win.webContents.on("render-process-gone", () => {
        if (!win.isDestroyed()) win.destroy();
      });
      announce();
      await win.loadURL(home);
      return win.isDestroyed() ? "failed" : "ok";
    } catch {
      if (child && !child.isDestroyed()) child.destroy();
      return "failed";
    } finally {
      opening.delete(taskId);
    }
  }
  ipcMain.handle(windowChannel, async (event, raw: unknown): Promise<State> => {
    const main = trusted(opts.win, event),
      owner = ownerFor(event);
    const action = request.safeParse(raw).data;
    if (!action || (!main && !owner) || !opts.active()) throw new ServiceError("access_denied");
    let status: State["status"] = "ok";
    switch (action.type) {
      case "state":
        break;
      case "ready":
        if (owner) {
          owner.ready = true;
          focus(owner.win);
          if (owner.pending) {
            post(owner.win, { type: "go", route: owner.pending });
            owner.pending = undefined;
          }
        }
        break;
      case "detach":
        if (!main) throw new ServiceError("access_denied");
        status = await open(action.taskId, action.route);
        break;
      case "saved":
        if (owner?.saving?.token === action.token) owner.saving.done(action.ok);
        break;
      case "focus":
        navigate(action.route);
        break;
      case "return": {
        const o = owners.get(action.taskId);
        if (!o || (!main && o !== owner)) return { ids: ids(), status: "failed" };
        if (await collect(o)) navigate(action.route ?? { page: "task", taskId: action.taskId });
        else status = "cancel";
        break;
      }
    }
    return main
      ? { status, ids: ids() }
      : { status, owner: owner?.scope.taskId, route: owner?.route, ids: [] };
  });
  return {
    size: () => owners.size + opening.size,
    visible(wc?: WebContents | null) {
      return [opts.win, ...Array.from(owners.values(), (o) => o.win)].some(
        (win) =>
          !win.isDestroyed() &&
          win.isVisible() &&
          !win.isMinimized() &&
          (wc === undefined || win.webContents === wc) &&
          win.webContents.getURL() === home,
      );
    },
    watching(taskId: string) {
      return watching(owners.get(taskId)?.win);
    },
    focus(taskId: string) {
      if (!owners.has(taskId)) return false;
      navigate({ page: "task", taskId });
      return true;
    },
    async drain() {
      if (opening.size) return false;
      for (const o of [...owners.values()]) if (!(await leave(o))) return false;
      return !owners.size;
    },
    destroy() {
      for (const o of [...owners.values()]) if (!o.win.isDestroyed()) o.win.destroy();
    },
    load(all: Task[]) {
      sessions.clear();
      tasks.clear();
      for (const t of all) tasks.set(t.taskId, t);
      for (const [id, o] of owners) if (!tasks.has(id)) o.win.destroy();
    },
    push(push: Push) {
      let deleted: string | undefined;
      if (push.service === "engine") {
        const e = push.event as EngineEvent;
        if (e.type === "task") tasks.set(e.task.taskId, e.task);
        if (e.type === "task_deleted") {
          deleted = e.taskId;
          owners.get(e.taskId)?.win.destroy();
        }
      }
      const update = push.service === "terminal" ? TerminalApi.events.parse(push.event) : undefined;
      if (update?.type === "terminal") sessions.set(update.terminal.terminalId, update.terminal);
      let privateVoice = false;
      for (const { win, scope } of owners.values()) {
        const value = scope.push(push);
        if (
          value &&
          push.service === "speech" &&
          (push.event as { type: string }).type === "partial"
        )
          privateVoice = true;
        if (value && !win.isDestroyed() && win.webContents.getURL() === home)
          win.webContents.send(channel.event, value);
      }
      if (deleted) tasks.delete(deleted);
      if (
        update?.type === "closed" &&
        (!update.instance || sessions.get(update.terminalId)?.instance === update.instance)
      )
        sessions.delete(update.terminalId);
      return privateVoice;
    },
    call(event: IpcMainInvokeEvent, call: Call, route: (c: Call) => Promise<unknown>) {
      if (
        call.service === "speech" &&
        ["start", "prepareOnline"].includes(call.method) &&
        !this.visible(event.sender)
      )
        throw new ServiceError("access_denied");
      if (!trusted(opts.win, event)) {
        const o = ownerFor(event);
        if (!o) throw new ServiceError("access_denied");
        return o.scope.call(call, route);
      }
      const input = call.input as {
        taskId?: string;
        terminalId?: string;
        type?: string;
        write?: unknown;
        box?: string;
        scope?: string;
      };
      const id =
        input?.taskId ?? (input?.terminalId ? sessions.get(input.terminalId)?.taskId : undefined);
      if (
        call.service === "engine" &&
        id &&
        input.type === "relocate" &&
        input.scope === "folder" &&
        ids().some((other) => tasks.get(other)?.projectDir === tasks.get(id)?.projectDir)
      )
        throw new ServiceError("access_denied");
      if (
        id &&
        owners.has(tasks.get(id)?.sideOf ?? id) &&
        ((call.service === "engine" &&
          ((input.type === "draft" && input.write) ||
            input.type === "delete" ||
            input.type === "move_task" ||
            input.type === "relocate" ||
            (input.type === "set_box" && input.box === "archived"))) ||
          (call.service === "terminal" &&
            ["create", "input", "resize", "close", "stopService"].includes(call.method)))
      )
        throw new ServiceError("access_denied");
      return route(call);
    },
  };
}
export type Windows = ReturnType<typeof taskWindows>;
