import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let active = false;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function setReading(value: boolean) {
  if (value === active) return;
  active = value;
  for (const fn of listeners) fn();
}
export function useReading() {
  return useSyncExternalStore(subscribe, () => active);
}
