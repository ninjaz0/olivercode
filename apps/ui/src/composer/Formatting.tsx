import { useDeferredValue, useState } from "react";
import { cx } from "../kit/cx.ts";
import { MarkdownText } from "../pages/task/MarkdownText.tsx";
import { formatShortcuts } from "../shortcuts/table.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import type { Format } from "./format.ts";
import { words } from "./text.ts";

export function Formatting({ text, change }: { text: string; change: (kind: Format) => void }) {
  const keys = useKeys();
  const [open, setOpen] = useState(true);
  const preview = useDeferredValue(text);
  return (
    <>
      <fieldset className="f oc-formats" aria-label={words.format}>
        {formatShortcuts.map(([key, id]) => {
          const [glyph, label] = words.styles[key];
          const title = [label, keys.keys(id).join(" "), key === "fence" && words.fenceEnd]
            .filter(Boolean)
            .join(" · ");
          return (
            <button
              type="button"
              key={key}
              aria-label={title}
              title={title}
              className={cx("pl", key === "italic" && "oc-italic")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => change(key)}
            >
              {glyph}
            </button>
          );
        })}
        <span className="sp" />
        <button type="button" className="pl" aria-pressed={open} onClick={() => setOpen(!open)}>
          {words.preview}
        </button>
      </fieldset>
      {open && preview && (
        <div className="oc-formatted" dir="auto">
          <MarkdownText text={preview} />
        </div>
      )}
    </>
  );
}
