import { useCallback, useRef, useState } from "react";
import { useToast } from "../kit/overlay.tsx";
import { errorText, words } from "./text.ts";

export function useAction() {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const run = useCallback(
    async (action: () => Promise<unknown>, failure = words.issue) => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      try {
        await action();
      } catch (error) {
        toast(errorText(error, failure));
      } finally {
        running.current = false;
        setPending(false);
      }
    },
    [toast],
  );
  return { run, pending };
}
