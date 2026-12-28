import { windowTitle } from "@olivercode/contracts";
import { useEffect, useRef } from "react";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { Announcements, type Notice, stateOf } from "./activity.ts";
import { useReading } from "./ReadAloudActive.ts";

export function Activity() {
  const route = useRoute();
  const reading = useReading();
  const id = route.page === "task" ? route.taskId : "";
  const {
    settings: { screenReader: mode, titleStatus },
  } = useSettings();
  const task = useApp((s) => s.tasks.get(id));
  const entries = useApp((s) => (mode !== "off" ? s.details.get(id)?.entries : undefined));
  const title = windowTitle(titleStatus && task ? stateOf(task) : undefined);
  const live = useRef<HTMLDivElement>(null);
  const reader = useRef(new Announcements());
  const queue = useRef(new Map<number, Notice>());
  const timer = useRef<number | undefined>(undefined);
  const turn = task?.turnId;
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    const el = live.current;
    if (!el || !id || !turn || mode === "off") return;
    reader.current = new Announcements();
    return () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      queue.current.clear();
      for (const zone of el.children) zone.textContent = "";
    };
  }, [id, turn, mode]);
  useEffect(() => {
    if (!task || !live.current || mode === "off") return;
    function say() {
      timer.current = undefined;
      const root = live.current;
      const next = Math.max(...queue.current.keys());
      const item = queue.current.get(next);
      if (!item || !root) return;
      queue.current.delete(next);
      const [a, b] = root.children;
      if (a && b) {
        const zone = a.textContent ? b : a;
        a.textContent = b.textContent = "";
        zone.textContent = item.text;
      }
      if (queue.current.size) timer.current = window.setTimeout(say, 1100);
    }
    for (const item of reader.current.take(task, entries, mode)) {
      if (item.priority === 3) {
        queue.current.clear();
        window.clearTimeout(timer.current);
        timer.current = undefined;
      }
      queue.current.set(item.priority, item);
    }
    if (queue.current.size && !timer.current)
      timer.current = window.setTimeout(say, queue.current.has(3) ? 80 : 550);
  }, [task, entries, mode]);
  return (
    <div ref={live} className="oc-announce">
      <div aria-live={reading ? "off" : "polite"} aria-atomic="true" />
      <div aria-live={reading ? "off" : "polite"} aria-atomic="true" />
    </div>
  );
}
