import type { TextModel, TextService } from "@olivercode/contracts";
import { useCallback, useEffect } from "react";
import { useClient } from "../app/client.tsx";
import { useRead } from "../pages/settings/useAction.ts";

export function useServices() {
  const { text } = useClient();
  const state = useRead(useCallback(() => text.list({}), [text]));
  const { retry } = state;
  useEffect(() => text.subscribe(() => void retry()), [text, retry]);
  return state;
}
export function serviceOptions(services: TextService[]) {
  return services
    .filter((s) => s.enabled && s.storage !== "missing")
    .map(({ serviceId, name, modelId }) => ({
      label: `${name} · ${modelId}${services.filter((s) => s.name === name && s.modelId === modelId).length > 1 ? ` · ${serviceId.slice(0, 6)}` : ""}`,
      value: { mode: "service" as const, serviceId, modelId },
    }));
}
export function sameModel(a: TextModel, b: TextModel) {
  if (a.mode === "service")
    return b.mode === "service" && a.serviceId === b.serviceId && a.modelId === b.modelId;
  if (a.mode === "model")
    return b.mode === "model" && a.agentId === b.agentId && a.modelId === b.modelId;
  return a.mode === b.mode;
}
