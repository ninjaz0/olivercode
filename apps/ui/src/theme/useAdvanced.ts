import { useLayoutEffect } from "react";
import { useSettings } from "../app/settings.tsx";
import { advancedSheet, installSheet } from "./advanced.ts";
import type { Resources } from "./assets.ts";

export function useAdvanced(assets: Resources, high: boolean) {
  const { settings, update } = useSettings();
  const a = settings.appearance;
  const enabled = settings.cssEnabled && a?.styleMode === "advanced";
  const id = a?.advancedCss;
  const source = assets.advanced?.id === id ? assets.advanced?.source : undefined;
  const missing = id && assets.missing.includes(id);
  useLayoutEffect(() => {
    if (!enabled) return;
    let remove: (() => void) | undefined;
    let failed = false;
    function disable() {
      if (failed) return;
      failed = true;
      remove?.();
      void update({ cssEnabled: false }).catch(() => {});
    }
    if (!id || missing) {
      disable();
      return;
    }
    if (!source || high) return;
    try {
      remove = installSheet(document, advancedSheet(source));
    } catch {
      disable();
      return;
    }
    window.addEventListener("error", disable);
    return () => {
      window.removeEventListener("error", disable);
      remove?.();
    };
  }, [id, source, enabled, missing, high, update]);
}
