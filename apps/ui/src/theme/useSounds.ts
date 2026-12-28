import type { SoundEvent } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { allowed, events, playerFor } from "./sound.ts";

export function useSounds() {
  const { settings } = useSettings();
  const player = playerFor(useClient());
  const current = useRef(settings);
  useLayoutEffect(() => {
    current.current = settings;
    player.sync(settings, document.hasFocus());
  }, [settings, player]);
  useEffect(() => {
    const focus = () => player.sync(current.current, true);
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [player]);
  const enabled = events.some((event) => allowed(settings, event, false));
  useEffect(() => {
    if (!enabled) return;
    function warm() {
      window.removeEventListener("keydown", warm, true);
      window.removeEventListener("pointerdown", warm, true);
      void player.warm(current.current).catch(() => {});
    }
    window.addEventListener("keydown", warm, true);
    window.addEventListener("pointerdown", warm, true);
    return () => {
      window.removeEventListener("keydown", warm, true);
      window.removeEventListener("pointerdown", warm, true);
    };
  }, [player, enabled]);
  return (event: SoundEvent, at: number) =>
    void player
      .notify(
        event,
        at,
        () => current.current,
        () => document.hasFocus(),
      )
      .catch(() => {});
}
