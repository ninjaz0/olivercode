import type { Visual } from "@olivercode/contracts";
import { visualPage } from "@olivercode/render";
import { useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { paint } from "./paint.ts";
import { r } from "./text.ts";
import "./render.css";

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
