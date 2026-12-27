import "./feedback.css";
import { useCallback, useSyncExternalStore } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { operationFor } from "./operations.ts";
import { shared } from "./text.ts";

export function useAction(owner: object, failure: string) {
  const toast = useToast();
  const op = operationFor(owner);
  const busy = useSyncExternalStore(op.subscribe, op.pending);
  const run = useCallback(
    async (work: () => Promise<unknown>, once = false) => {
      try {
        return await op.run(work, once);
      } catch {
        toast(failure);
        return false;
      }
    },
    [op, toast, failure],
  );
  return { busy, run };
}

export function usePreferences() {
  const { settings, update } = useSettings();
  const { busy, run } = useAction(useClient().settings, shared.saveFailed);
  const save = useCallback(
    (patch: Parameters<typeof update>[0]) => run(() => update(patch)),
    [run, update],
  );
  return { settings, save, saving: busy };
}
