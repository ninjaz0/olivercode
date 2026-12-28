import { useEffect, useRef } from "react";
import { useClient } from "../app/client.tsx";
import { command, failure } from "../app/commands.ts";
import { taskList } from "../app/list.ts";
import { go, type Route, useRoute } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { useSave } from "../app/shared.tsx";
import { useStore } from "../app/store.ts";
import { useToast } from "../kit/overlay.tsx";
import { workspaceReady } from "../pages/task/side.ts";
import type { ShortcutId } from "./table.ts";
import { keyText } from "./text.ts";
import { useKeys } from "./useKeys.ts";

function focusRegion(reverse: boolean) {
  const regions = Array.from(
    document.querySelectorAll<HTMLElement>(".win > :is(.side,main,.right,.hd)"),
  ).filter((el) => el.getClientRects().length > 0);
  const index = regions.findIndex((el) => el.contains(document.activeElement));
  const next = regions[(index + (reverse ? -1 : 1) + regions.length) % regions.length];
  if (!next) return;
  const item = Array.from(
    next.querySelectorAll<HTMLElement>(
      "button:enabled,input:enabled,textarea:enabled,[tabindex='0']",
    ),
  ).find((el) => el.getClientRects().length);
  if (item) item.focus();
  else {
    next.tabIndex = -1;
    next.focus();
  }
}

export type WorkspaceCommand = "previous" | "next" | "focus" | "reverse";
// Return true only when the tab strip or the workspace focus manager handled
// this command. Otherwise retain task cycling and the standard region order.
export function useNavigation(dark: boolean, takeOver?: (id: WorkspaceCommand) => boolean) {
  const route = useRoute(),
    keys = useKeys(),
    save = useSave(),
    store = useStore(),
    client = useClient(),
    toast = useToast();
  const { settings } = useSettings();
  const history = useRef<{ pages: Route[]; at: number; pending?: Route }>({ pages: [], at: -1 });
  const last = useRef<Extract<Route, { page: "task" }>>(undefined);
  useEffect(() => {
    const h = history.current;
    if (h.pages[h.at] === route) return;
    if (route.page === "task" && route.panel) last.current = route;
    // Only advance history on committed navigation. Editors may cancel a route change.
    if (h.pending === route) h.at = h.pages.indexOf(route);
    else if (route.page !== "welcome") {
      const safe = route.page === "new" && route.text ? { ...route, text: undefined } : route;
      h.pages = [...h.pages.slice(0, h.at + 1), safe].slice(-50);
      h.at = h.pages.length - 1;
    }
    h.pending = undefined;
    return () => document.querySelector(".win")?.removeAttribute("data-expanded");
  }, [route]);
  return (event: KeyboardEvent) => {
    const match = (id: ShortcutId) => keys.match(event, id);
    const { sidebar } = settings;
    if (takeOver) {
      for (const id of ["previous", "next", "focus", "reverse"] as const)
        if (match(id) && takeOver(id)) return true;
    }
    if (match("auto")) go({ page: "auto" });
    else if (match("appearance") || match("themeEditor"))
      go({ page: "settings", section: match("themeEditor") ? "look/edit" : "look" });
    else if (match("cycle")) void save({ theme: dark ? "light" : "dark" });
    else if (match("focus") || match("reverse")) focusRegion(match("reverse"));
    else if (match("back") || match("forward")) {
      const h = history.current,
        step = match("back") ? -1 : 1;
      for (let i = h.at + step; i >= 0 && i < h.pages.length; i += step) {
        const page = h.pages[i];
        if (page && (page.page !== "task" || store.get().tasks.has(page.taskId))) {
          h.pending = page;
          go(page);
          break;
        }
      }
    } else {
      const jump = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).find((n) =>
        match(`jump${n}` as ShortcutId),
      );
      if (jump || match("previous") || match("next")) {
        const ids = taskList(
          store.get(),
          sidebar,
          settings.folderOrder === "manual",
          new Set(),
        ).flatMap((row) => ("taskId" in row ? [row.taskId] : []));
        const current = route.page === "task" ? ids.indexOf(route.taskId) : -1;
        const index = jump
          ? jump - 1
          : match("next")
            ? (current + 1) % ids.length
            : current <= 0
              ? ids.length - 1
              : current - 1;
        const id = ids[index];
        if (id) go({ page: "task", taskId: id });
        return true;
      }
      if (route.page !== "task") return false;
      const { taskId } = route;
      const task = store.get().tasks.get(taskId);
      if (!task) return false;
      if (match("openEditor"))
        void client.shell
          .openFile({ projectDir: task.workDir, path: "", with: "editor" })
          .catch((error) => toast(failure(error)));
      else if (match("right"))
        void save({ sidebar: { ...sidebar, rightOpen: !sidebar.rightOpen } });
      else if (match("close") && route.panel) go({ page: "task", taskId });
      else if (match("reopen") && last.current && store.get().tasks.has(last.current.taskId))
        go(last.current);
      else if (match("expand") && sidebar.rightOpen)
        document.querySelector(".win")?.toggleAttribute("data-expanded");
      else if (match("pin") || match("read"))
        void command(
          client.engine,
          match("pin")
            ? { type: "pin", taskId, pinned: !task.pinned }
            : { type: "mark_read", taskId, unread: !task.unread },
        ).catch((error) => toast(failure(error)));
      else if (match("web") || match("files") || match("side")) {
        const panel = match("side") ? "side" : match("files") ? "files" : "web";
        if (
          panel === "side" &&
          (!workspaceReady(task) ||
            task.box === "archived" ||
            !store.get().agents.get(task.agentId)?.status.capabilities.readOnly)
        )
          toast(keyText.unavailable);
        else
          go({
            page: "task",
            taskId,
            panel: sidebar.rightOpen && route.panel === panel ? undefined : panel,
          });
      } else return false;
    }
    return true;
  };
}
