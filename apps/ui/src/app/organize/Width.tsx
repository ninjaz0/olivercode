import { useRef } from "react";
import { useSettings } from "../settings.tsx";
import { useSave } from "../shared.tsx";
import { defaults } from "./model.ts";
import { o } from "./text.ts";

const clamp = (width: number) =>
  Math.max(245, Math.min(440, Math.round(width), window.innerWidth - 430));
export function SideGrip({ side }: { side: boolean }) {
  const { settings } = useSettings();
  const prefs = settings.organizer ?? defaults;
  const save = useSave();
  const width = prefs.width ?? 272;
  const start = useRef<number>(undefined);
  function commit(w: number) {
    const open = w >= 180;
    void save({
      organizer: { ...prefs, width: open ? clamp(w) : prefs.width },
      sidebar: {
        ...settings.sidebar,
        open,
        ...(open && window.innerWidth < 1260 && { rightOpen: false }),
      },
    });
  }
  return (
    <button
      type="button"
      className="grip oc-left-grip"
      aria-label={o.resize}
      title={o.resize}
      aria-expanded={side}
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = e.clientX;
        }
      }}
      onPointerMove={(e) => {
        if (start.current === undefined) return;
        const value = (side ? width : 0) + e.clientX - start.current;
        e.currentTarget.style.left = `${Math.max(1, Math.min(445, value + 5))}px`;
      }}
      onPointerUp={(e) => {
        if (start.current === undefined) return;
        const delta = e.clientX - start.current;
        start.current = undefined;
        e.currentTarget.style.removeProperty("left");
        commit(
          Math.abs(delta) < 4 ? (side ? 0 : width) : side ? width + delta : Math.max(245, delta),
        );
      }}
      onLostPointerCapture={(e) => {
        start.current = undefined;
        e.currentTarget.style.removeProperty("left");
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") commit(width === 245 ? 0 : width - 20);
        else if (e.key === "ArrowRight") commit(side ? width + 20 : width);
        else if (e.key === "Home") commit(0);
        else if (e.key === "End") commit(440);
        else return;
        e.preventDefault();
      }}
      onClick={(e) => {
        if (e.detail === 0) commit(side ? 0 : width);
      }}
    />
  );
}
