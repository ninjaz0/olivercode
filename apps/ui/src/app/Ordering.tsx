import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";
import { useToast } from "../kit/overlay.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useClient } from "./client.tsx";
import { failure } from "./commands.ts";
import { Dialog } from "./Dialog.tsx";
import type { ListItem } from "./list.ts";
import { destination, drop, type Motion, nudge, selectionFor } from "./ordering.ts";
import { moveWithUndo } from "./organize/move.ts";
import { o } from "./organize/text.ts";
import { composing, useOperation } from "./shared.tsx";
import { useStore } from "./store.ts";
import type { OfferUndo } from "./TaskMenu.tsx";
import { order } from "./undo.ts";
import { flow } from "./workflows.ts";

export function useOrdering(
  rows: ListItem[],
  selection: ReadonlySet<string>,
  select: (s: Set<string>) => void,
  offerUndo: OfferUndo,
) {
  const { engine } = useClient();
  const keys = useKeys();
  const store = useStore();
  const hint = flow.hint(keys.keys("orderUp").join(" "), keys.keys("orderDown").join(" "));
  const aria = [keys.map.orderUp, keys.map.orderDown]
    .filter(Boolean)
    .join(" ")
    .replaceAll("Ctrl+", "Control+");
  const toast = useToast();
  const source = useRef<Motion>(undefined);
  const marker = useRef<HTMLButtonElement>(undefined);
  const { busy, run } = useOperation();
  const [failures, report] = useState<{
    moved: number;
    rows: { id: string; title: string; error: string }[];
  }>();
  function send(m: Motion) {
    if (m.type === "move_tasks" && m.taskIds.length > 1000) return toast(flow.many);
    void run(async () => {
      const id = order();
      const { receipt: r, undo, warning } = await moveWithUndo(engine, store.get(), m);
      if (undo) offerUndo(warning ? o.laterFailed : flow.moved, undo, id);
      if (m.type === "move_tasks") {
        const titles = new Map(
          rows.flatMap((t) => ("taskId" in t ? [[t.taskId, t.title] as const] : [])),
        );
        const result = new Map(r.results?.map((item) => [item.taskId, item]));
        const failed = m.taskIds.flatMap((id) => {
          const row = result.get(id);
          if (row && !row.error) return [];
          return [{ id, title: titles.get(id) || id, error: failure(row?.error) }];
        });
        if (failed.length) {
          if (m.taskIds.length > 1) select(new Set(failed.map((t) => t.id)));
          report({ moved: m.taskIds.length - failed.length, rows: failed });
          return;
        }
      }
    });
  }
  function clear() {
    if (marker.current) delete marker.current.dataset.drop;
    marker.current = undefined;
  }
  function bindings(row: ListItem) {
    const target = destination(row);
    if (!target) return;
    const at = (e: DragEvent<HTMLButtonElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      return (
        source.current &&
        drop(source.current, target, e.clientY < rect.y + rect.height / 2 ? "before" : "after")
      );
    };
    const canDrag = !!(target.taskId || target.groupId);
    return {
      draggable: canDrag,
      title: canDrag ? hint : undefined,
      "aria-keyshortcuts": canDrag && aria ? aria : undefined,
      onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
        const up = keys.match(e.nativeEvent, "orderUp");
        if (
          !canDrag ||
          composing(e.nativeEvent) ||
          (!up && !keys.match(e.nativeEvent, "orderDown"))
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        if (busy || e.repeat) return;
        const motion = selectionFor(rows, selection, target);
        if (!motion) return;
        const next = nudge(rows, motion, up ? "before" : "after");
        if (next) send(next);
        else toast(up ? flow.top : flow.bottom);
      },
      onDragStart(e: DragEvent<HTMLButtonElement>) {
        const m = selectionFor(rows, selection, target);
        if (!m || busy) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-olivercode-order", m.type);
        source.current = m;
      },
      onDragOver(e: DragEvent<HTMLButtonElement>) {
        const move = at(e);
        clear();
        if (!move) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        marker.current = e.currentTarget;
        e.currentTarget.dataset.drop = move.anchor?.side ?? "group";
      },
      onDragLeave(_e: DragEvent<HTMLButtonElement>) {
        clear();
      },
      onDragEnd() {
        clear();
        source.current = undefined;
      },
      onDrop(e: DragEvent<HTMLButtonElement>) {
        const move = at(e);
        clear();
        source.current = undefined;
        if (!move) return;
        e.preventDefault();
        e.stopPropagation();
        send(move);
      },
    };
  }
  return {
    bindings,
    nudge(row: ListItem, up: boolean) {
      const target = destination(row);
      if (!target) return;
      const from = selectionFor(rows, selection, target);
      const next = from && nudge(rows, from, up ? "before" : "after");
      if (next) send(next);
      else toast(up ? flow.top : flow.bottom);
    },
    dialog: failures && (
      <Dialog
        title={failures.moved ? flow.partial(failures.moved) : flow.refused}
        cancel={flow.off}
        busy={false}
        onClose={() => report(undefined)}
      >
        <div className="oc-flow-list">
          {failures.rows.map((r) => (
            <div key={r.id} className="oc-flow-line">
              <b>{r.title}</b>
              <small className="rd">{r.error}</small>
            </div>
          ))}
        </div>
      </Dialog>
    ),
  };
}
export type Bindings = ReturnType<ReturnType<typeof useOrdering>["bindings"]>;
