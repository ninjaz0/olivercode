import type { BrowserDisplay, PreviewState } from "@olivercode/contracts";
import { useState } from "react";
import { Button, IconButton, Segmented } from "../../kit/basic.tsx";
import { dimensions } from "./tabs.ts";
import { t } from "./text.ts";

export function Tools({
  page,
  change,
}: {
  page: PreviewState;
  change: (patch: Partial<BrowserDisplay>) => void;
}) {
  const d = page.display;
  if (!d) return null;
  return (
    <div className="web-tools">
      <Segmented
        size="sm"
        label={t.size}
        value={d.size}
        onChange={(size) =>
          change({ size, ...(size === "phone" || size === "tablet" ? dimensions[size] : {}) })
        }
        options={
          [
            { value: "pc", label: t.pc },
            { value: "phone", label: t.phone },
            { value: "tablet", label: t.tablet },
            { value: "custom", label: t.custom },
          ] as const
        }
      />
      {d.size !== "pc" && <Dimensions key={`${d.width}x${d.height}`} display={d} change={change} />}
      <Segmented
        size="sm"
        label={t.look}
        value={d.appearance}
        onChange={(appearance) => change({ appearance })}
        options={[
          { value: "system", label: t.system },
          { value: "light", label: t.light },
          { value: "dark", label: t.dark },
        ]}
      />
      <div className="f">
        <Button
          size="sm"
          aria-label={t.smaller}
          disabled={d.zoom <= 0.3}
          onClick={() => change({ zoom: Math.max(0.25, Math.round(d.zoom * 10 - 1) / 10) })}
        >
          −
        </Button>
        <Button size="sm" title={t.reset} onClick={() => change({ zoom: 1 })}>
          {Math.round(d.zoom * 100)}%
        </Button>
        <IconButton
          size="sm"
          label={t.larger}
          icon="plus"
          disabled={d.zoom >= 5}
          onClick={() => change({ zoom: Math.min(5, Math.round(d.zoom * 10 + 1) / 10) })}
        />
      </div>
    </div>
  );
}
function Dimensions({
  display,
  change,
}: {
  display: BrowserDisplay;
  change: (patch: Partial<BrowserDisplay>) => void;
}) {
  const [width, w] = useState(display.width);
  const [height, h] = useState(display.height);
  return (
    <form
      className="f"
      onSubmit={(e) => {
        e.preventDefault();
        change({ size: "custom", width, height });
      }}
    >
      <input
        aria-label={t.width}
        type="number"
        required
        min={240}
        max={2560}
        value={width || ""}
        onChange={(e) => w(+e.target.value)}
      />{" "}
      ×
      <input
        aria-label={t.height}
        type="number"
        required
        min={240}
        max={2560}
        value={height || ""}
        onChange={(e) => h(+e.target.value)}
      />
      <Button type="submit" size="sm">
        {t.apply}
      </Button>
      <IconButton
        size="sm"
        label={t.rotate}
        icon="redo"
        onClick={() => change({ width: display.height, height: display.width })}
      />
    </form>
  );
}
