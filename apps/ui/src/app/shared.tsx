import type { AppSettings, Task } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Done, Failed, Icon, LineCount, Spinner, Waiting } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { useToast } from "../kit/overlay.tsx";
import { failure } from "./commands.ts";
import { useSettings } from "./settings.tsx";
import { statusOf } from "./status.ts";
import { text } from "./text.ts";

export function agentName(id: string) {
  const key = id.toLowerCase();
  return Object.hasOwn(text.agentNames, key)
    ? text.agentNames[key as keyof typeof text.agentNames]
    : id;
}
export function agentIcon(id: string): IconName {
  switch (id.toLowerCase()) {
    case "claude":
    case "claude-code":
      return "claude";
    case "codex":
      return "codex";
    case "anti":
    case "antigravity":
      return "anti";
    case "buddy":
    case "workbuddy":
      return "buddy";
    case "trae":
      return "trae";
    default:
      return "cube";
  }
}
export function Avatar({
  icon,
  large,
  label,
}: {
  icon: IconName;
  large?: boolean;
  label?: string;
}) {
  return (
    <span className={large ? "av lg" : "av"} title={label}>
      <Icon name={icon} size={large ? "l" : undefined} />
    </span>
  );
}
export function clock(time: number, mode: AppSettings["clock"]) {
  return new Date(time).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: mode === "12",
  });
}
export function relative(time: number, mode: AppSettings["clock"], now = Date.now()) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return text.just;
  if (minutes < 60) return text.minutes(minutes);
  const day = new Date(now);
  const date = new Date(time);
  if (day.toDateString() === date.toDateString()) return clock(time, mode);
  day.setDate(day.getDate() - 1);
  return day.toDateString() === date.toDateString() ? text.yesterday : text.monthDay(date);
}
export function TaskTime({ task }: { task: Task }) {
  const { settings } = useSettings();
  const running = task.state === "running";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), running ? 1000 : 60000);
    return () => clearInterval(tick);
  }, [running]);
  const seconds = Math.max(0, Math.floor((now - (task.startedAt ?? task.createdAt)) / 1000));
  const value =
    task.box === "snoozed"
      ? task.wakeOnQuota
        ? text.times.quota
        : task.wakeAt
          ? clock(task.wakeAt, settings.clock)
          : text.times.never
      : running
        ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
        : relative(task.updatedAt, settings.clock, now);
  return (
    <span className="k3 t12 f n oc-time">
      {task.pinned && <Icon name="pin" size="xs" />}
      {value}
    </span>
  );
}
export function TaskStatus({ task }: { task: Task }) {
  const status = statusOf(task);
  const { settings } = useSettings();
  const { tone } = status;
  const value =
    task.state === "quota_exhausted" && task.resetsAt && !task.folderMissing
      ? `${status.text}，${text.reset(clock(Date.parse(task.resetsAt), settings.clock))}`
      : status.text;
  return (
    <span className={`s ${{ bad: "rd", wait: "am", run: "k2", done: "k3", idle: "k3" }[tone]}`}>
      {tone === "run" ? (
        <Spinner />
      ) : tone === "wait" ? (
        <Waiting />
      ) : tone === "bad" ? (
        <Failed />
      ) : tone === "done" ? (
        <Done />
      ) : (
        <Icon name={task.state === "stopped" ? "stop" : "clock"} size="s" />
      )}
      <span className="el">{value}</span>
      <span className="sp" />
      {tone === "run" && task.progress && (
        <span className="k3 n">
          {task.progress.current}/{task.progress.total}
        </span>
      )}
      {tone === "done" && task.summary && (
        <LineCount added={task.summary.additions} removed={task.summary.deletions} />
      )}
    </span>
  );
}

export function useSave() {
  const { update } = useSettings();
  const toast = useToast();
  return useCallback(
    async (patch: Partial<AppSettings>) => {
      try {
        await update(patch);
        return true;
      } catch {
        toast(text.savedFailed);
        return false;
      }
    },
    [update, toast],
  );
}
export function useOperation() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const toast = useToast();
  const run = useCallback(
    async (action: () => Promise<void>, fallback?: string) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      try {
        await action();
      } catch (e) {
        toast(failure(e, fallback));
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
export function menuKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (composing(e.nativeEvent) || !["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(e.key))
    return;
  const options = Array.from(e.currentTarget.querySelectorAll("button:enabled")).filter(
    (x): x is HTMLButtonElement => x instanceof HTMLButtonElement,
  );
  const index =
    document.activeElement instanceof HTMLButtonElement
      ? options.indexOf(document.activeElement)
      : -1;
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End" || (e.key === "ArrowUp" && index < 0)
        ? options.length - 1
        : index + (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey) ? 1 : -1);
  e.preventDefault();
  options[(next + options.length) % options.length]?.focus();
}
export function MenuItems({ label, children }: { label: string; children: React.ReactNode }) {
  const group = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      group.current
        ?.querySelector<HTMLButtonElement>("button:enabled")
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <fieldset className="oc-menu" aria-label={label} ref={group} onKeyDown={menuKeys}>
      {children}
    </fieldset>
  );
}
