import type { PreviewState } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { IconButton } from "../../kit/basic.tsx";
import { t } from "./text.ts";
export function Find({ page, close }: { page: PreviewState; close: () => void }) {
  const { shell } = useClient();
  const [text, set] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const { previewId, find } = page;
  useEffect(() => {
    box.current?.focus();
    return () => {
      void shell.previewFind({ previewId, text: "", next: false, forward: true }).catch(() => {});
    };
  }, [previewId, shell]);
  function search(forward: boolean, next = true, query = text) {
    void shell.previewFind({ previewId, text: query, next, forward }).catch(() => {});
  }
  return (
    <div className="tl web-find">
      <input
        ref={box}
        className="addr"
        aria-label={t.find}
        value={text}
        onChange={(e) => {
          set(e.target.value);
          search(true, false, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            search(!e.shiftKey);
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
      />
      {text && find && (
        <span className="n">
          {find.current} / {find.total}
        </span>
      )}
      <IconButton size="sm" label={t.previous} icon="cl" onClick={() => search(false)} />
      <IconButton size="sm" label={t.next} icon="cr" onClick={() => search(true)} />
      <IconButton size="sm" label={t.close} icon="x" onClick={close} />
    </div>
  );
}
