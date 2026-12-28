import type { Visual } from "@olivercode/contracts";
import { flowRows, linePoints, pageLines, slices, swatch } from "@olivercode/render/drawing";
import { r } from "./text.ts";

type Drawing = Exclude<Visual, { kind: "bars" | "table" }>;
type Text = (
  s: string,
  x: number,
  y: number,
  width: number,
  strong?: boolean,
  ink?: string,
) => void;
const previewLines = 9;
const pieSize = (width: number) => Math.min(206, width * 0.35);

export function drawingHeight(v: Visual, width: number) {
  switch (v.kind) {
    case "bars":
      return v.items.length * 30 + 54;
    case "table":
      return v.rows.length * 30 + 54;
    case "line":
      return 276;
    case "pie":
      return Math.max(pieSize(width), v.items.length * 30) + 70;
    case "flow":
      return Math.min(
        2040,
        62 + v.steps.length * 34 + (v.links?.length ?? v.steps.length - 1) * 22,
      );
    case "page":
      return Math.min(previewLines, pageLines(v).length) * 26 + 100;
  }
}

export function draw(
  ctx: CanvasRenderingContext2D,
  v: Drawing,
  w: number,
  h: number,
  color: (name: string) => string,
  text: Text,
) {
  function box(x: number, y: number, width: number, height: number, fill: string, radius = 10) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fillStyle = color(fill);
    ctx.fill();
  }
  if (v.kind === "line") {
    const { points, low, high } = linePoints(v);
    const left = 78,
      right = w - 42,
      top = 64,
      bottom = h - 42;
    const point = ({ x, y }: { x: number; y: number }) =>
      [left + x * (right - left), top + y * (bottom - top)] as const;
    const ticks = low === high ? [0.5] : [0, 0.25, 0.5, 0.75, 1];
    for (const y of ticks) {
      const [, baseline] = point({ x: 0, y });
      ctx.fillStyle = color("line2");
      ctx.fillRect(left, baseline, right - left, 1);
      const value = String(Number((high - y * (high - low)).toPrecision(5)));
      text(value, 16, baseline, left - 22, false, "ink3");
    }
    ctx.strokeStyle = color("s0");
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const p of points) ctx.lineTo(...point(p));
    ctx.stroke();
    const gap = Math.ceil((points.length - 1) / Math.max(1, Math.floor((right - left) / 72)));
    points.forEach((p, i) => {
      const [x, y] = point(p);
      const last = points.length - 1;
      if (i !== last && (i % gap !== 0 || (i > 0 && last - i < gap))) return;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = color("bg");
      ctx.fill();
      ctx.stroke();
      ctx.textAlign = "center";
      text(p.label, x, bottom + 22, 70, false, "ink2");
      text(String(p.value), x, y - 16, 70, true);
      ctx.textAlign = "left";
    });
    return;
  }
  if (v.kind === "pie") {
    const d = pieSize(w),
      x = d / 2 + 20,
      y = (h + 36) / 2;
    const start = d + 44;
    const rows = slices(v);
    rows.forEach(({ label, value, start: a, end: b, share }, i) => {
      if (a !== b) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.arc(x, y, d / 2, Math.PI * (2 * a - 0.5), Math.PI * (2 * b - 0.5));
        ctx.closePath();
        ctx.fillStyle = color(swatch(i));
        ctx.fill();
        ctx.strokeStyle = color("bg");
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      const row = y + (i - (rows.length - 1) / 2) * 30;
      box(start, row - 5, 10, 10, swatch(i), 3);
      const compact = w - start < 220;
      text(label, start + 18, row, w - start - (compact ? 93 : 165), true);
      ctx.textAlign = "right";
      if (!compact) text(String(value), w - 95, row, 65, false, "ink2");
      text(share, w - 18, row, 60, false, "ink2");
      ctx.textAlign = "left";
    });
    return;
  }
  if (v.kind === "flow") {
    const rows = flowRows(v);
    const tall = rows.length * 34 + rows.reduce((n, row) => n + row.targets.length, 0) * 22;
    const scale = Math.min(1, (h - 62) / tall);
    let y = 46;
    ctx.save();
    ctx.scale(1, scale);
    for (const { label, number, targets } of rows) {
      box(16, y, w - 32, 30, "bg2", 8);
      text(String(number), 30, y + 15, 34, true, "blueink");
      text(label, 64, y + 15, w - 94, true);
      y += 34;
      for (const t of targets) {
        text(t.to > number ? "↓" : "↑", 32, y + 9, 28, true, "blueink");
        if (v.links)
          text(
            [t.label, `${t.to} · ${v.steps[t.to - 1]}`].filter(Boolean).join("  →  "),
            64,
            y + 9,
            w - 94,
            false,
            "ink2",
          );
        y += 22;
      }
    }
    ctx.restore();
    return;
  }
  const lines = pageLines(v);
  box(16, 46, w - 32, h - 60, "bg2");
  text(v.alt, 32, 68, w - 64, false, "ink2");
  lines.slice(0, previewLines).forEach((line, i) => {
    const more = i === previewLines - 1 && lines.length > previewLines;
    text(more ? r.more : line, 32, 96 + i * 26, w - 64, i === 0, more ? "blueink" : "ink");
  });
}
