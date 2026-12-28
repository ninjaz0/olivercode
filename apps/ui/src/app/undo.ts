import { createContext, useEffect, useRef, useState } from "react";
import type { OfferUndo } from "./TaskMenu.tsx";

interface Item {
  message: string;
  run: () => Promise<void>;
  order: number;
  expires: number;
}
let serial = 0;
export function order() {
  return ++serial;
}
export const UndoContext = createContext<OfferUndo | undefined>(undefined);
export function addUndo(items: Item[], item: Item, now: number) {
  return [...items.filter((x) => x.expires > now), item].sort((a, b) => a.order - b.order);
}
export function useUndoHistory(error: (e: unknown) => void) {
  const [items, setItems] = useState<Item[]>([]);
  const active = useRef(false);
  const undo = items.at(-1);
  const offerUndo: OfferUndo = (message, run, id = order()) => {
    const now = Date.now();
    setItems((old) => addUndo(old, { message, run, order: id, expires: now + 5000 }, now));
  };
  useEffect(() => {
    if (!undo) return;
    const timeout = setTimeout(
      () => setItems((old) => old.filter((i) => i.expires > Date.now())),
      Math.max(0, undo.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [undo]);
  function undoNow() {
    if (!undo || active.current) return;
    setItems((old) => old.filter((i) => i !== undo && i.expires > Date.now()));
    if (undo.expires <= Date.now()) return;
    active.current = true;
    void undo
      .run()
      .catch(error)
      .finally(() => {
        active.current = false;
      });
  }
  return { undo, undoNow, offerUndo };
}
