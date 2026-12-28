import type { Task } from "@olivercode/contracts";
import { type DragEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { droppedPart, pathPart } from "../../composer/attachments.ts";
import { draftFor, type Part } from "../../composer/draft.ts";
import { problem } from "../../composer/limits.ts";
import { prepare } from "../../composer/save.ts";
import { useToast } from "../../kit/overlay.tsx";
import { useClient } from "../client.tsx";
import { selectRange } from "../list.ts";
import { isAway } from "../ownership.ts";
import { useSettings } from "../settings.tsx";
import { useStore } from "../store.ts";
import type { OfferUndo, useTaskMenu } from "../TaskMenu.tsx";
import { o } from "./text.ts";

export function useAttachments(offerUndo: OfferUndo) {
  const client = useClient(),
    store = useStore(),
    toast = useToast();
  const { settings } = useSettings();
  async function add(task: Task, files?: File[]) {
    const id = task.taskId;
    function valid() {
      const latest = store.get().tasks.get(id);
      return (
        latest?.workDir === task.workDir &&
        !isAway(id) &&
        latest.box !== "archived" &&
        !latest.delegate &&
        !latest.sideOf
      );
    }
    if (!valid()) return toast(o.dropError);
    const draft = draftFor(client, id);
    await draft.ready;
    const parts: Part[] = [];
    if (files) {
      if (files.length > 100) throw new Error();
      for (const file of files) {
        const part = await droppedPart(file, client.shell, settings.shrinkImages);
        if (!part) throw new Error();
        parts.push(part);
        if (problem(parts)) throw new Error();
      }
    } else {
      const { paths, sizes } = await client.shell.pickFiles({ multiple: true });
      parts.push(...paths.map((p, i) => pathPart(p, sizes?.[i])));
    }
    if (!parts.length) return;
    if (!valid() || draft.failed || draft.retired || draft.get().editing) throw new Error();
    const issue = problem([...draft.get().parts, ...parts]);
    if (issue) return toast(issue);
    draft.attach(...parts);
    const added = draft.get().parts.slice(-parts.length);
    if (!(await draft.flush())) return toast(o.draftError);
    offerUndo(o.attached(task.title, added.length), async () => {
      if (!valid() || draft.retired || !added.every((p) => draft.get().parts.includes(p)))
        throw new Error("changed");
      for (const part of added) draft.remove(part);
      if (!(await draft.flush())) throw new Error("changed");
    });
  }
  return (task: Task, files?: File[]) =>
    prepare(client.engine, add(task, files)).catch(() => toast(o.dropError));
}
export function useRows(
  positions: ReadonlyMap<string, number>,
  menu: ReturnType<typeof useTaskMenu>,
  offerUndo: OfferUndo,
) {
  const store = useStore();
  const attach = useAttachments(offerUndo);
  const [range, setRange] = useState(new Set<string>());
  const end = useRef<() => void>(undefined);
  const ignore = useRef(false);
  useEffect(() => () => end.current?.(), []);
  function target(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes("Files") || !(e.target instanceof Element)) return;
    const row = e.target.closest<HTMLElement>(".oc-item");
    const id = row?.querySelector<HTMLElement>("button[data-task]")?.dataset.task;
    const task = id && store.get().tasks.get(id);
    if (!task || !row) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    return { row, task };
  }
  return {
    range,
    handlers: {
      onDragOverCapture(e: DragEvent<HTMLDivElement>) {
        const hit = target(e);
        if (hit) hit.row.dataset.files = "";
      },
      onDragLeaveCapture(e: DragEvent<HTMLDivElement>) {
        if (e.target instanceof Element)
          e.target.closest(".oc-item")?.removeAttribute("data-files");
      },
      onDropCapture(e: DragEvent<HTMLDivElement>) {
        const hit = target(e);
        if (!hit) return;
        delete hit.row.dataset.files;
        void attach(hit.task, [...e.dataTransfer.files]);
      },
      onClickCapture(e: React.MouseEvent) {
        if (ignore.current && e.detail) {
          e.preventDefault();
          e.stopPropagation();
          ignore.current = false;
        }
      },
      onPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
        ignore.current = false;
        if (menu.busy || e.button !== 0 || !(e.target instanceof Element)) return;
        const source = e.target.closest<HTMLElement>("[data-sweep]");
        const id = source?.dataset.sweep;
        if (!source || !id) return;
        const area = e.currentTarget;
        const snapshot = store.get().tasks;
        const box = snapshot.get(id)?.box;
        if (box !== "active" && box !== "snoozed" && box !== "settled") return;
        const order = [...positions.keys()].filter((key) => snapshot.get(key)?.box === box);
        const controller = new AbortController();
        const options = { signal: controller.signal, capture: true };
        let ids = [id],
          drag = false,
          inside = false;
        const cleanup = () => {
          controller.abort();
          setRange(new Set());
          end.current = undefined;
        };
        end.current = cleanup;
        window.addEventListener(
          "pointermove",
          (p) => {
            if (p.pointerId !== e.pointerId || (Math.abs(p.clientY - e.clientY) < 6 && !drag))
              return;
            drag = true;
            const hit = document.elementFromPoint(p.clientX, p.clientY)?.closest(".oc-item");
            const key = hit?.querySelector<HTMLElement>("[data-task]")?.dataset.task;
            inside = !!hit && area.contains(hit) && !!key && order.includes(key);
            if (inside && key) {
              ids = selectRange(order, id, key);
              setRange(new Set(ids));
            }
          },
          options,
        );
        window.addEventListener(
          "pointerup",
          (p) => {
            if (p.pointerId !== e.pointerId) return;
            cleanup();
            if (!drag) return;
            ignore.current = true;
            const fresh = store.get().tasks;
            if (
              inside &&
              ids.every(
                (key) =>
                  fresh.get(key)?.box === box &&
                  fresh.get(key)?.sidebarRevision === snapshot.get(key)?.sidebarRevision,
              )
            )
              menu.move(ids, { box: box === "active" ? "settled" : "active" });
          },
          options,
        );
        window.addEventListener("pointercancel", cleanup, options);
        // The originating hover button disappears when we cross into the
        // next row. Its blur must not cancel a sweep still inside the window.
        window.addEventListener("blur", cleanup, { signal: controller.signal });
        window.addEventListener(
          "keydown",
          (k) => {
            if (k.key === "Escape") {
              ignore.current = true;
              k.preventDefault();
              cleanup();
            }
          },
          options,
        );
      },
    },
  };
}
