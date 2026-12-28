import { type PointerEvent, useRef } from "react";
import { t } from "./text.ts";

export type Rect = { x: number; y: number; w: number; h: number };
export const initialArea = { x: 0.12, y: 0.12, w: 0.55, h: 0.24 };
const clamp = (n: number, max = 1, min = 0) => Math.min(max, Math.max(min, n));
function point(e: PointerEvent) {
  const bounds = e.currentTarget.getBoundingClientRect();
  return {
    x: clamp((e.clientX - bounds.left) / bounds.width),
    y: clamp((e.clientY - bounds.top) / bounds.height),
  };
}
export function describe({ x, y, w, h }: Rect) {
  return t.region(
    Math.round(x * 100),
    Math.round(y * 100),
    Math.round(w * 100),
    Math.round(h * 100),
  );
}
export function Area({
  value,
  set,
  hidden,
}: {
  value: Rect;
  hidden?: boolean;
  set: (value: Rect) => void;
}) {
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const { x, y, w, h } = value;
  return (
    <button
      type="button"
      className="fv-area"
      aria-label={`${t.area} · ${describe(value)} · ${t.areaHint}`}
      title={t.areaHint}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = point(e);
      }}
      onLostPointerCapture={() => {
        start.current = undefined;
      }}
      onPointerMove={(e) => {
        if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const a = start.current,
          b = point(e);
        set({
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          w: Math.abs(a.x - b.x),
          h: Math.abs(a.y - b.y),
        });
      }}
      onKeyDown={(e) => {
        const dx = e.key === "ArrowRight" ? 0.01 : e.key === "ArrowLeft" ? -0.01 : 0;
        const dy = e.key === "ArrowDown" ? 0.01 : e.key === "ArrowUp" ? -0.01 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        set(
          e.shiftKey
            ? { x, y, w: clamp(w + dx, 1 - x, 0.01), h: clamp(h + dy, 1 - y, 0.01) }
            : { x: clamp(x + dx, 1 - w), y: clamp(y + dy, 1 - h), w, h },
        );
      }}
    >
      <span
        hidden={hidden}
        style={{
          left: `${x * 100}%`,
          top: `${y * 100}%`,
          width: `${w * 100}%`,
          height: `${h * 100}%`,
        }}
      />
    </button>
  );
}
export function crop(source: HTMLCanvasElement, { x, y, w, h }: Rect) {
  const result = document.createElement("canvas");
  if (!w || !h) throw new Error("empty");
  const ctx = result.getContext("2d");
  if (!ctx) throw new Error("canvas");
  for (const edge of [1800, 1440, 1024]) {
    const ratio = Math.min(1, edge / Math.max(source.width * w, source.height * h));
    result.width = Math.max(1, Math.round(source.width * w * ratio));
    result.height = Math.max(1, Math.round(source.height * h * ratio));
    ctx.drawImage(
      source,
      x * source.width,
      y * source.height,
      w * source.width,
      h * source.height,
      0,
      0,
      result.width,
      result.height,
    );
    const data = result.toDataURL("image/png").split(",")[1];
    if (data && (data.length * 3) / 4 <= 10 * 1024 * 1024) return data;
  }
  throw new Error("limit");
}
