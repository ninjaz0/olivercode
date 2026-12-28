import type { SpeechModel, VoiceModel } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";

export function useSpeechModel(enabled = true, id: VoiceModel = "int8") {
  const { speech } = useClient();
  const [model, setModel] = useState<SpeechModel | null>();
  const revision = useRef(0);
  const retry = useCallback(async () => {
    const at = ++revision.current;
    setModel(undefined);
    const result = await speech.status({ model: id }).catch(() => null);
    if (at === revision.current) setModel(result);
  }, [speech, id]);
  useEffect(() => {
    if (!enabled) return;
    const off = speech.subscribe((event) => {
      if (event.type === "model" && (event.model.id ?? "int8") === id) {
        revision.current++;
        setModel(event.model);
      }
    });
    void retry();
    return () => {
      revision.current++;
      off();
    };
  }, [speech, retry, enabled, id]);
  return { model: model && (model.id ?? "int8") !== id ? undefined : model, retry };
}
