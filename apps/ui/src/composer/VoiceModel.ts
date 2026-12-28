import type { SpeechModel } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";

export function useSpeechModel(enabled = true) {
  const { speech } = useClient();
  const [model, setModel] = useState<SpeechModel | null>();
  const revision = useRef(0);
  const retry = useCallback(async () => {
    const at = ++revision.current;
    setModel(undefined);
    const result = await speech.status({}).catch(() => null);
    if (at === revision.current) setModel(result);
  }, [speech]);
  useEffect(() => {
    if (!enabled) return;
    const off = speech.subscribe((event) => {
      if (event.type === "model") {
        revision.current++;
        setModel(event.model);
      }
    });
    void retry();
    return () => {
      revision.current++;
      off();
    };
  }, [speech, retry, enabled]);
  return { model, retry };
}
