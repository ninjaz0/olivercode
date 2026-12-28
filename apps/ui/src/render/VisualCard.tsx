import type { Visual } from "@olivercode/contracts";
import { visualPage } from "@olivercode/render";
import { useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { draw, drawingHeight } from "./drawing.ts";
import { r } from "./text.ts";
import "./render.css";

function paint(canvas: HTMLCanvasElement, visual: Visual) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const css = getComputedStyle(canvas);
  const color = (name: string) => css.getPropertyValue(`--${name}`).trim();
  const w = Math.max(
    visual.kind === "table" ? (visual.rows[0]?.length ?? 1) * 116 : 320,
    Math.min(1200, canvas.parentElement?.clientWidth ?? 640),
  );
  const h = drawingHeight(visual, w);
  canvas.width = w * 2;
  canvas.height = h * 2;
  canvas.style.width = `${w}px`;
  ctx.scale(2, 2);
  ctx.fillStyle = color("bg");
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "middle";
  const text = (s: string, x: number, y: number, width: number, strong = false, ink = "ink") => {
    ctx.font = `${strong ? "600 " : ""}14px ${css.fontFamily}`;
    ctx.fillStyle = color(ink);
    if (ctx.measureText(s).width > width) {
      const letters = Array.from(s);
      let lo = 0,
        hi = letters.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (ctx.measureText(`${letters.slice(0, mid).join("")}…`).width > width) hi = mid - 1;
        else lo = mid;
      }
      s = `${letters.slice(0, lo).join("")}…`;
    }
    ctx.fillText(s, x, y);
  };
  text(visual.title, 16, 23, w - 32, true);
  if (visual.kind !== "bars" && visual.kind !== "table")
    return draw(ctx, visual, w, h, color, text);
  if (visual.kind === "bars") {
    const max = Math.max(...visual.items.map((x) => x.value));
    const number = Math.max(
      44,
      ...visual.items.map((x) => ctx.measureText(String(x.value)).width + 12),
    );
    const start = Math.min(
      160,
      Math.max(88, ...visual.items.map((x) => ctx.measureText(x.label).width + 28)),
    );
    visual.items.forEach(({ label, value }, i) => {
      const y = 56 + i * 30;
      text(label, 16, y, start - 24);
      const length = max ? (value / max) * Math.max(12, (w - start - number - 20) * 0.94) : 0;
      if (length) {
        ctx.beginPath();
        ctx.roundRect(start, y - 7, length, 14, 5);
        ctx.fillStyle = color("s0");
        ctx.fill();
      }
      text(String(value), start + length + 8, y, number, false, "ink2");
    });
  } else {
    visual.rows.forEach((row, i) => {
      const y = 56 + i * 30;
      if (i % 2 === 0) {
        ctx.fillStyle = color("bg2");
        ctx.fillRect(8, y - 15, w - 16, 30);
      }
      const width = (w - 16) / row.length;
      row.forEach((s, j) => {
        text(s, 16 + j * width, y, width - 14, i === 0);
      });
    });
  }
}
export function VisualCard({
  visual,
  text,
  reveal,
}: {
  visual: Visual;
  text: string;
  reveal: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [alt, setAlt] = useState(false);
  const expanded = alt || reveal;
  const [interactive, open] = useState(false);
  const [dark, theme] = useState(false);
  const { shell } = useClient();
  const toast = useToast();
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node?.parentElement) return;
    const root = node.closest(".win");
    const draw = () => {
      theme(root?.getAttribute("data-theme") === "dark");
      paint(node, visual);
    };
    const size = new ResizeObserver(draw);
    size.observe(node.parentElement);
    const settings = new MutationObserver(draw);
    if (root)
      settings.observe(root, {
        attributes: true,
        attributeFilter: ["data-theme", "style", "class"],
      });
    draw();
    return () => {
      size.disconnect();
      settings.disconnect();
    };
  }, [visual]);
  async function save() {
    try {
      const image = canvas.current?.toDataURL("image/png");
      const data = image?.split(",")[1];
      if (!data || data.length > 4194304) throw Error();
      if (!window.olivercode) {
        const link = document.createElement("a");
        link.download = "chart.png";
        link.href = image;
        link.click();
        return;
      }
      if ((await shell.saveVisual({ data })).saved) toast(r.saved);
    } catch {
      toast(r.saveFailed);
    }
  }
  return (
    <div className="box oc-visual">
      <div className="oc-visual-chart" data-skip-copy="">
        <canvas ref={canvas} role="img" aria-label={`${visual.title} · ${visual.alt}`}>
          {!expanded && text}
        </canvas>
      </div>
      <div className="f" data-skip-copy="">
        {!reveal && (
          <Button size="sm" aria-expanded={alt} onClick={() => setAlt(!alt)}>
            {r.alt}
          </Button>
        )}
        <span className="sp" />
        <Button size="sm" onClick={() => void save()}>
          {visual.kind === "page" ? r.preview : r.picture}
        </Button>
        <Button
          size="sm"
          onClick={() => {
            if (!window.olivercode) open(true);
            else void shell.showVisual({ visual, dark }).catch(() => toast(r.failed));
          }}
        >
          {visual.kind === "page" ? r.page : r.open}
        </Button>
      </div>
      {expanded && <pre>{text}</pre>}
      {interactive && !window.olivercode && (
        <Sheet width={730} label={visual.title} onClose={() => open(false)}>
          <iframe
            className="oc-visual-frame"
            title={visual.title}
            sandbox=""
            srcDoc={visualPage(visual, dark)}
          />
        </Sheet>
      )}
    </div>
  );
}
