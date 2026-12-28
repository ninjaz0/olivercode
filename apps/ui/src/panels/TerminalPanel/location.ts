import { type RefObject, useLayoutEffect } from "react";
import { go, type Route, useRoute } from "../../app/route.ts";

type Position = { line: number; column: number };
const positions = new WeakMap<Route, Position>();
export function openTerminalFile(taskId: string, path: string, line = 1, column = 1) {
  const route: Route = { page: "task", taskId, panel: "files", path };
  positions.set(route, { line, column });
  go(route);
}

// Scope the location to one navigation. The relative file path stays intact
// (including '#' or ':' in names) and the files panel still owns every read.
export function useTerminalLocation(
  path: string,
  box: RefObject<HTMLElement | null>,
  rows: string[],
  virtual: { scrollToIndex: (index: number, options: { align: "center" }) => void },
) {
  const route = useRoute();
  const target =
    route.page === "task" && route.path === path && route.panel === "files"
      ? positions.get(route)
      : undefined;
  useLayoutEffect(() => {
    if (!target) return;
    const row = Math.min(target.line, rows.length) - 1;
    virtual.scrollToIndex(row, { align: "center" });
    let frame = 0;
    let tries = 0;
    function show() {
      const el = box.current?.querySelector<HTMLElement>(`[data-index="${row}"] > span:last-child`);
      if (!el) {
        if (++tries < 12) frame = requestAnimationFrame(show);
        return;
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let offset = Math.min(target?.column ?? 1, Math.max(1, rows[row]?.length ?? 1)) - 1;
      for (let part = walker.nextNode(); part; part = walker.nextNode()) {
        const length = part.textContent?.length ?? 0;
        if (offset < length) {
          const range = document.createRange();
          range.setStart(part, offset);
          range.setEnd(part, offset + 1);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          const bounds = range.getBoundingClientRect();
          const parent = box.current;
          if (parent)
            parent.scrollLeft +=
              bounds.left - parent.getBoundingClientRect().left - parent.clientWidth / 2;
          break;
        }
        offset -= length;
      }
    }
    frame = requestAnimationFrame(show);
    return () => cancelAnimationFrame(frame);
  }, [box, rows, virtual, target]);
}
