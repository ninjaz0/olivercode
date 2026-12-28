import type { AppSettings, Organizer, Task } from "@olivercode/contracts";
import { Fragment, type ReactNode, useEffect, useRef } from "react";
import { useLinks } from "../../pages/pr/shared.tsx";
import { taskList } from "../list.ts";
import { isAway, owner } from "../ownership.ts";
import { currentRoute, go, type Route } from "../route.ts";
import { useSettings } from "../settings.tsx";
import type { AppState } from "../store.ts";
import { currentFilter } from "./views.ts";

export function OrderedCards({
  children,
}: {
  children: [ReactNode, ReactNode, ReactNode, ReactNode];
}) {
  const { settings } = useSettings();
  const [steps, changes, helpers, terminal] = children;
  const cards = { steps, changes, helpers, terminal };
  return (settings.organizer?.cards ?? (["steps", "changes", "helpers", "terminal"] as const)).map(
    (k) => <Fragment key={k}>{cards[k]}</Fragment>,
  );
}
export function frontPanel(route: Route, settings: AppSettings) {
  return (
    route.page === "task" &&
    settings.sidebar.rightOpen &&
    (route.panel === "side" || route.panel === "helpers") &&
    settings.organizer?.inMain.includes(route.panel)
  );
}
export function useProactive(task: Task, helping: boolean, count: number) {
  const { settings } = useSettings();
  const prefs = settings.organizer;
  const pulls = useLinks().some((l) => l.taskId === task.taskId);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!prefs?.proactive.length) return;
    const present = { helpers: helping, changes: count > 0, pr: pulls };
    const candidates = prefs.proactive.filter(
      (p) => present[p] && !seen.current.has(p) && !prefs.hiddenPanels.includes(p),
    );
    for (const panel of candidates) seen.current.add(panel);
    const route = currentRoute();
    if (
      route.page !== "task" ||
      route.taskId !== task.taskId ||
      route.panel ||
      route.entryId ||
      route.citation ||
      route.find ||
      route.beside
    )
      return;
    if (candidates[0]) go({ ...route, panel: candidates[0] });
  }, [prefs, task.taskId, helping, count, pulls]);
}
export function afterSend(taskId: string, settings: AppSettings, state: AppState) {
  const prefs: Organizer | undefined = settings.organizer;
  if (owner || !prefs || prefs.afterSend === "stay") return false;
  if (prefs.afterSend === "next") {
    const ids = taskList(state, settings.sidebar, settings.folderOrder === "manual", new Set(), {
      prefs,
      filter: currentFilter(),
    }).flatMap((row) =>
      "taskId" in row && row.box === "active" && !isAway(row.taskId) ? [row.taskId] : [],
    );
    const at = ids.indexOf(taskId);
    const next = ids[(at + 1) % ids.length];
    if (next && next !== taskId) {
      go({ page: "task", taskId: next });
      return true;
    }
  }
  go({ page: "new" });
  return true;
}
