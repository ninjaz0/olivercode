import type { EnginePort } from "@olivercode/contracts";
import { useCallback, useSyncExternalStore } from "react";
import { onPendingDrafts, pendingDrafts } from "./save.ts";

// This marker keeps the desktop quit handshake active during the debounce,
// even after the user has switched away from the editor that owns the write.
export function DraftStatus({ engine }: { engine: EnginePort }) {
  const subscribe = useCallback((notify: () => void) => onPendingDrafts(engine, notify), [engine]);
  const pending = useSyncExternalStore(subscribe, () => pendingDrafts(engine));
  return pending ? <span hidden data-oc-dirty="" /> : null;
}
