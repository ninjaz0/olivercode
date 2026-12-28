import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Segmented } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Area, crop, describe, initialArea, type Rect } from "./Area.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

type Tool = "box" | "text" | "mask";
type Mark = { tool: Tool; area: Rect; value: string };
const options = [
  { value: "box", label: t.box },
  { value: "text", label: t.write },
  { value: "mask", label: t.mask },
] as const;
const whole = { x: 0, y: 0, w: 1, h: 1 };
function draw(canvas: HTMLCanvasElement, source: HTMLImageElement, marks: Mark[]) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { naturalWidth: w, naturalHeight: h } = source;
  if (!w || !h) return;
  // Use exactly the pixels in the decoded, oriented raster. No EXIF, original bytes or layers in the result.
  const ratio = Math.min(1, 1800 / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * ratio));
  canvas.height = Math.max(1, Math.round(h * ratio));
  const { width, height } = canvas;
  const unit = Math.max(1, Math.max(width, height) / 600);
  ctx.drawImage(source, 0, 0, width, height);
  ctx.lineWidth = 3 * unit;
  ctx.textBaseline = "middle";
  for (const { tool, area, value } of marks) {
    const x = Math.floor(area.x * width),
      y = Math.floor(area.y * height);
    const dx = Math.ceil((area.x + area.w) * width) - x,
      dy = Math.ceil((area.y + area.h) * height) - y;
    if (tool === "mask") {
      // Cover edge pixels too. A blur or translucent fill can leak the source.
      ctx.fillStyle = "black";
      ctx.fillRect(x, y, dx, dy);
    } else if (tool === "box") {
      ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--red").trim();
      ctx.strokeRect(x, y, dx, dy);
    } else if (value.trim()) {
      ctx.font = `600 ${Math.min(36 * unit, dy * 0.85)}px system-ui`;
      ctx.strokeStyle = "white";
      ctx.strokeText(value, x, y + dy / 2, dx);
      ctx.fillStyle = "black";
      ctx.fillText(value, x, y + dy / 2, dx);
    }
  }
}
export default function Annotate({
  image,
  zoom,
  mode,
  cite,
  close,
}: {
  image: HTMLImageElement;
  zoom: number;
  mode: "crop" | "mark";
  cite: Source["cite"];
  close: () => void;
}) {
  const toast = useToast();
  const [marks, set] = useState<Mark[]>([]);
  const [tool, select] = useState<Tool>("box");
  const [area, move] = useState(initialArea);
  const [active, edit] = useState(true);
  const [value, type] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const cropMode = mode === "crop";
  const valid = area.w > 0.002 && area.h > 0.002 && (cropMode || tool !== "text" || !!value.trim());
  useLayoutEffect(() => {
    if (canvas.current)
      draw(
        canvas.current,
        image,
        active && !cropMode && valid ? [...marks, { tool, area, value }] : marks,
      );
  }, [image, marks, active, cropMode, tool, area, value, valid]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !document.querySelector('[role="alertdialog"]')) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [close]);
  function send() {
    const source = canvas.current;
    if (!source?.width || !source.height) return;
    try {
      const png = crop(source, cropMode ? area : whole);
      cite(cropMode ? describe(area) : t.annotated(source.width, source.height), undefined, png);
      close();
    } catch {
      toast(t.attachError);
    }
  }
  return (
    <>
      <div className="fv-bar fv-markup">
        {!cropMode && (
          <>
            <Segmented
              label={t.annotate}
              size="sm"
              options={options}
              value={tool}
              onChange={(tool) => {
                select(tool);
                edit(true);
              }}
            />
            {tool === "text" && (
              <input
                maxLength={80}
                placeholder={t.label}
                aria-label={t.label}
                value={value}
                onChange={(e) => {
                  type(e.target.value);
                  edit(true);
                }}
              />
            )}
            <Button
              size="sm"
              disabled={!active || !valid || marks.length >= 63}
              onClick={() => {
                set([...marks, { area, tool, value }]);
                edit(false);
                type("");
              }}
            >
              {t.apply}
            </Button>
            <Button
              size="sm"
              disabled={!marks.length}
              onClick={() => {
                set(marks.slice(0, -1));
                edit(false);
              }}
            >
              {t.undo}
            </Button>
          </>
        )}
        <span className="sp" />
        <Button size="sm" onClick={close}>
          {t.cancel}
        </Button>
        <Button size="sm" kind="primary" disabled={active ? !valid : !marks.length} onClick={send}>
          {cropMode ? t.sendCrop : t.sendMarked}
        </Button>
      </div>
      <div className="pb fv-picture">
        <div
          className={cropMode ? "fv-drawing" : "fv-drawing marking"}
          style={{ width: `${zoom * 100}%` }}
        >
          <canvas ref={canvas} aria-label={t.pictureCopy} />
          <Area
            value={area}
            hidden={!active}
            set={(r) => {
              move(r);
              edit(true);
            }}
          />
        </div>
      </div>
    </>
  );
}
