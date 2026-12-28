import type { BrowserElement, BrowserStyle } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, IconButton, Segmented } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import type { WebPanelProps } from "../WebPanel.tsx";
import { t } from "./text.ts";

type Point = { x: number; y: number };
type Tool = "pen" | "box" | "mask" | "word";
type Mark = { tool: Tool; path: Point[]; word: string };
function paint(ctx: CanvasRenderingContext2D, m: Mark) {
  const a = m.path[0],
    b = m.path.at(-1);
  if (!a || !b) return;
  const scale = ctx.canvas.width / (ctx.canvas.getBoundingClientRect().width || ctx.canvas.width);
  const css = getComputedStyle(ctx.canvas);
  ctx.strokeStyle = css.getPropertyValue("--red").trim() || css.getPropertyValue("--blue").trim();
  ctx.lineWidth = 3 * scale;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (m.tool === "mask") {
    const rect: [number, number, number, number] = [
      Math.floor(Math.min(a.x, b.x)),
      Math.floor(Math.min(a.y, b.y)),
      Math.ceil(Math.abs(b.x - a.x)) + 1,
      Math.ceil(Math.abs(b.y - a.y)) + 1,
    ];
    // Remove the source pixels even when a custom theme uses a translucent ink.
    ctx.clearRect(...rect);
    ctx.fillStyle = css.getPropertyValue("--ink").trim();
    ctx.fillRect(...rect);
  } else if (m.tool === "word") {
    ctx.fillStyle = ctx.strokeStyle;
    ctx.font = `600 ${Math.round(18 * scale)}px sans-serif`;
    ctx.fillText(m.word, a.x, a.y);
  } else if (m.tool === "box") ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  else {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    for (const p of m.path) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
}
export function Draw({
  data,
  attach,
  close,
}: {
  data: string;
  attach: NonNullable<WebPanelProps["onAttach"]>;
  close: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const source = useRef<HTMLImageElement>(null);
  const [tool, set] = useState<Tool>("pen");
  const [word, write] = useState("");
  const [ready, loaded] = useState(false);
  const [count, show] = useState(0);
  const marks = useRef<Mark[]>([]);
  const active = useRef<Mark>(undefined);
  const toast = useToast();
  function draw() {
    const ctx = canvas.current?.getContext("2d"),
      img = source.current;
    if (!ctx || !img) return;
    ctx.drawImage(img, 0, 0);
    for (const mark of marks.current) paint(ctx, mark);
  }
  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - box.left) * e.currentTarget.width) / box.width,
      y: ((e.clientY - box.top) * e.currentTarget.height) / box.height,
    };
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    const m = active.current,
      ctx = e.currentTarget.getContext("2d");
    if (!m || !ctx || m.path.length > 6000) return;
    m.path.push(point(e));
    if (m.tool === "pen") paint(ctx, { ...m, path: m.path.slice(-2) });
    else {
      draw();
      paint(ctx, m);
    }
  }
  async function send() {
    const data = canvas.current?.toDataURL().split(",")[1];
    if (!data) return;
    try {
      if ((await attach({ type: "image", data, mimeType: "image/png" })) !== false) close();
    } catch {
      toast(t.shotError);
    }
  }
  return (
    <Sheet width={900} label={t.draw} className="web-editor" onClose={close}>
      <div className="f">
        <Segmented
          size="sm"
          label={t.draw}
          value={tool}
          onChange={set}
          options={[
            { value: "pen", label: t.pen },
            { value: "box", label: t.box },
            { value: "word", label: t.word },
            { value: "mask", label: t.mask },
          ]}
        />
        {tool === "word" && (
          <input
            className="addr"
            aria-label={t.word}
            placeholder={t.word}
            maxLength={80}
            value={word}
            onChange={(e) => write(e.target.value)}
          />
        )}
        <IconButton
          icon="undo"
          label={t.undo}
          disabled={!count}
          onClick={() => {
            marks.current.pop();
            show(marks.current.length);
            draw();
          }}
        />
        <span className="sp" />
        <IconButton icon="x" label={t.cancel} onClick={close} />
      </div>
      <img
        hidden
        ref={source}
        alt=""
        src={`data:image/png;base64,${data}`}
        onLoad={(e) => {
          if (!canvas.current) return;
          canvas.current.width = e.currentTarget.naturalWidth;
          canvas.current.height = e.currentTarget.naturalHeight;
          draw();
          loaded(true);
        }}
      />
      <div className="web-frame">
        <canvas
          ref={canvas}
          aria-label={t.draw}
          onPointerDown={(e) => {
            if (count >= 200 || !ready || active.current) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            active.current = { tool, word, path: [point(e)] };
          }}
          onPointerMove={move}
          onPointerCancel={() => {
            active.current = undefined;
            draw();
          }}
          onPointerUp={(e) => {
            if (!active.current) return;
            move(e);
            marks.current.push(active.current);
            active.current = undefined;
            show(marks.current.length);
            draw();
          }}
        />
      </div>
      <Button kind="primary" disabled={!ready} onClick={() => void send()}>
        {t.addShot}
      </Button>
    </Sheet>
  );
}

export function Trial({
  target,
  previewId,
  close,
}: {
  target: BrowserElement;
  previewId: string;
  close: () => void;
}) {
  const { shell } = useClient();
  const toast = useToast();
  const [styles, set] = useState<BrowserStyle>({});
  useEffect(
    () => () => {
      void shell.previewStyle({ previewId, change: null }).catch(() => {});
    },
    [shell, previewId],
  );
  function apply(next: BrowserStyle) {
    const value = { ...styles, ...next };
    set(value);
    void shell.previewStyle({ previewId, change: { ref: target.ref, styles: value } }).catch(() => {
      toast(t.selectionError);
      close();
    });
  }
  return (
    <div className="web-tools t12">
      <b>{t.unsaved}</b>
      <label>
        {t.color}
        <input type="color" onChange={(e) => apply({ color: e.target.value })} />
      </label>
      <label>
        {t.space}
        <input
          type="range"
          min={0}
          max={100}
          value={styles.padding ?? 0}
          onChange={(e) => apply({ padding: +e.target.value })}
        />
        {styles.padding}
      </label>
      <label>
        {t.font}
        <input
          type="range"
          min={8}
          max={100}
          value={styles.fontSize ?? 16}
          onChange={(e) => apply({ fontSize: +e.target.value })}
        />
        {styles.fontSize}
      </label>
      <Button size="sm" onClick={close}>
        {t.reset}
      </Button>
    </div>
  );
}
