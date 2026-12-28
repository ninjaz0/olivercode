import type { AppSettings, EngineEvent, ShellApi, SoundEvent, Task } from "@olivercode/contracts";
import { noticeMode } from "@olivercode/contracts";
import { badgeBitmap } from "@olivercode/health/desktop";
import {
  app,
  type BrowserWindow,
  Menu,
  Notification,
  nativeImage,
  powerSaveBlocker,
  shell,
  Tray,
} from "electron";
import type { z } from "zod";
import {
  active,
  allowsNotice,
  label,
  notice,
  noticeKind,
  plain,
  waiting,
  working,
} from "./activity.ts";
import { noticeQueue } from "./notices.ts";
import { text } from "./text.ts";

type Go = Extract<z.infer<typeof ShellApi.events>, { type: "go" }>;
type Hooks = {
  watching?(taskId: string): boolean;
  open(route?: Go): void;
  quit(): void;
  rescue(): void;
  sound(event: SoundEvent): void;
  notice(title: string, body: string, taskId: string): void;
};

// The two arcs of the prototype logo, drawn at 2x. NativeImage expects BGRA.
function icon(dot: boolean) {
  const size = 36;
  const bitmap = Buffer.alloc(size * size * 4);
  const mac = process.platform === "darwin";
  for (let i = 0; i < size * size; i++) {
    const x = (i % size) - 17.5,
      y = Math.floor(i / size) - 17.5;
    const radius = Math.hypot(x, y);
    const mark = dot && Math.hypot(x - 11, y + 11) < 5;
    if (!mark && ((x > 0 && y < 0) || Math.min(Math.abs(radius - 13), Math.abs(radius - 6)) > 1.9))
      continue;
    bitmap.set(mark ? [49, 57, 219, 255] : mac ? [0, 0, 0, 255] : [220, 104, 12, 255], i * 4);
  }
  const image = nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 2 });
  if (mac) image.setTemplateImage(true);
  return image;
}

export function createSystem(win: BrowserWindow, prefs: () => AppSettings, hooks: Hooks) {
  const normal = icon(false);
  const marked = icon(true);
  const tray = new Tray(normal);
  const tasks = new Map<string, Task>();
  const notices = new Map<string, Notification>();
  const limited = new Set<string>();
  let badge = -1;
  let blocker: number | undefined;
  const go = (taskId: string) => hooks.open({ type: "go", to: "task", taskId });
  const open = () => hooks.open();
  const create = () => hooks.open({ type: "go", to: "new" });
  const board = () => hooks.open({ type: "go", to: "board" });
  function setBadge(n: number) {
    n = prefs().health.badge ? Math.min(999, n) : 0;
    if (badge === n) return;
    badge = n;
    tray.setImage(n > 0 ? marked : normal);
    tray.setToolTip(n > 0 ? text.waiting(n) : text.app);
    if (process.platform === "win32")
      win.setOverlayIcon(
        n > 0 ? nativeImage.createFromBitmap(badgeBitmap(n), { width: 32, height: 32 }) : null,
        text.waiting(n),
      );
    else app.setBadgeCount(n);
  }
  function awake(value: boolean) {
    if (value && blocker === undefined) blocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!value && blocker !== undefined) {
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    }
  }
  function refresh() {
    // A side question is part of the task it asks about, not a row of its own.
    const all = [...tasks.values()].filter((task) => !task.sideOf);
    const need = all.filter((t) => t.box === "active" && waiting(t));
    const busy = all.filter(working);
    awake(prefs().keepAwake && busy.length > 0);
    setBadge(new Set(need.map((task) => task.delegate?.rootTaskId ?? task.taskId)).size);
    const rows = [...need, ...busy].map((task) => ({
      label: `${plain(task.title || text.app).replaceAll("&", "&&")}    ${label(task)}`,
      click: () => go(task.taskId),
    }));
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...rows,
        ...(rows.length ? [{ type: "separator" as const }] : []),
        { label: text.newTask, click: create },
        { label: text.board, click: board },
        { label: text.open, click: open },
        { label: text.rescue, click: hooks.rescue },
        { type: "separator" },
        { label: text.quit, click: hooks.quit },
      ]),
    );
  }
  tray.on("click", () => {
    if (process.platform === "darwin") return;
    tray.popUpContextMenu();
  });
  if (process.platform === "darwin") {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: text.app,
          submenu: [
            { label: text.newTask, click: create },
            { label: text.board, click: board },
            { label: text.preferences, click: () => hooks.open({ type: "go", to: "settings" }) },
            { type: "separator" },
            { label: text.rescue, click: hooks.rescue },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { label: text.quit, click: hooks.quit },
          ],
        },
        {
          label: text.edit,
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ],
        },
        {
          label: text.window,
          submenu: [
            { role: "minimize" },
            { role: "zoom" },
            { label: text.closeWindow, role: "close" },
          ],
        },
      ]),
    );
  } else Menu.setApplicationMenu(null);

  const queue = noticeQueue(({ taskId, title, body, action, kind }) => {
    const task = tasks.get(taskId);
    const settings = prefs();
    if (hooks.watching?.(taskId) || !task || !allowsNotice(task, settings, kind)) return;
    const { notify, sounds } = settings;
    const mode = noticeMode(notify, kind);
    if (mode === "off") return;
    // The three task cues have a single player. Quota remains a system cue.
    if (mode === "sound" || mode === "both") {
      if (kind === "quota") {
        if (mode === "sound" || !notify.system || !Notification.isSupported()) shell.beep();
      } else if (!win.isFocused() || sounds?.foreground) hooks.sound(kind);
    }
    if (mode === "sound") return;
    if (notify.inApp && win.isFocused()) hooks.notice(plain(title), plain(body), taskId);
    if (!notify.system || !Notification.isSupported()) return;
    const item = new Notification({
      title: plain(title),
      body: plain(body),
      silent: kind !== "quota" || mode !== "both",
      ...(process.platform === "win32" &&
        prefs().health.sticky && { timeoutType: "never" as const }),
      actions: [{ type: "button", text: action }],
    });
    notices.get(taskId)?.close();
    notices.set(taskId, item);
    const openTask = () => go(taskId);
    item.once("click", openTask);
    item.once("action", openTask);
    item.once("close", () => {
      if (notices.get(taskId) === item) notices.delete(taskId);
    });
    item.show();
  });
  function show(taskId: string, title: string, body: string, action: string) {
    const task = tasks.get(taskId);
    const kind = task && noticeKind(task);
    if (kind && allowsNotice(task, prefs(), kind))
      queue.push({ taskId, title, body, action, kind });
  }
  function update(event: EngineEvent) {
    if (event.type === "task_deleted") {
      tasks.delete(event.taskId);
      queue.cancel(event.taskId);
      notices.get(event.taskId)?.close();
      notices.delete(event.taskId);
      refresh();
    } else if (event.type === "task") {
      const task = event.task;
      const old = tasks.get(task.taskId);
      tasks.set(task.taskId, task);
      if (task.state === "quota_exhausted") limited.add(task.agentId);
      if (old?.state !== task.state || (old?.unread && !task.unread))
        notices.get(task.taskId)?.close();
      if (task.quotaNotice && old?.quotaNotice !== task.quotaNotice)
        show(task.taskId, task.title || text.app, text.quotaNotice[task.quotaNotice], text.view);
      if (
        old?.state !== task.state ||
        task.pending !== old?.pending ||
        old?.planReady !== task.planReady
      ) {
        const note = notice(task, prefs().notify);
        if (note) show(note.taskId, note.title, note.body, note.action);
        else {
          queue.cancel(task.taskId);
          notices.get(task.taskId)?.close();
          notices.delete(task.taskId);
        }
      }
      if (
        old?.state !== task.state ||
        old?.title !== task.title ||
        old.box !== task.box ||
        old.planReady !== task.planReady
      )
        refresh();
    } else if (
      event.type === "agent" &&
      limited.has(event.status.agentId) &&
      event.quota.kind === "known"
    ) {
      const available = event.quota.pools.every(
        (pool) =>
          pool.meters.length > 0 &&
          pool.meters.every((meter) =>
            meter.remaining != null
              ? meter.remaining > 0
              : meter.usedPercent != null && meter.usedPercent < 100,
          ),
      );
      if (!available) return;
      limited.delete(event.status.agentId);
      const pending = [...tasks.values()].filter(
        (task) =>
          task.agentId === event.status.agentId &&
          task.state === "quota_exhausted" &&
          allowsNotice(task, prefs()),
      );
      const first = pending[0];
      if (first && noticeMode(prefs().notify, "quota") !== "off")
        show(
          first.taskId,
          `${first.agentId} ${text.restored}`,
          text.quotaAvailable(pending.length),
          text.view,
        );
    }
  }
  function clearNotices() {
    queue.clear();
    for (const item of notices.values()) {
      item.removeAllListeners("click");
      item.removeAllListeners("action");
      item.close();
    }
    notices.clear();
  }
  return {
    refresh,
    setBadge,
    update,
    load(items: Task[]) {
      clearNotices();
      tasks.clear();
      limited.clear();
      for (const task of items) {
        tasks.set(task.taskId, task);
        if (task.state === "quota_exhausted") limited.add(task.agentId);
      }
      refresh();
    },
    pull(taskId: string, number: number, reason: string) {
      if (!tasks.has(taskId)) return;
      const detail: Record<string, string> = {
        conflict: "有冲突待解决",
        failed: "检查没有通过",
        feedback: "有新的评审意见",
        approval: "检查需要批准",
        closed: "已关闭",
        merged: "已合并",
      };
      const kind =
        reason === "closed" || reason === "merged"
          ? "finished"
          : reason === "failed" || reason === "conflict"
            ? "failed"
            : "waiting";
      queue.push({
        taskId,
        kind,
        title: `合并请求 #${number}`,
        body: detail[reason] ?? "有新进展",
        action: "打开任务",
      });
    },
    notify(taskId: string, title: string, body: string) {
      const task = tasks.get(taskId);
      if (!task) return;
      const note = notice(task, prefs().notify);
      if (note) show(taskId, title, body, note.action);
    },
    count: () => [...tasks.values()].filter(active).length,
    pause() {
      awake(false);
    },
    close() {
      awake(false);
      clearNotices();
      setBadge(0);
      tray.destroy();
    },
  };
}
