import type { Citation, Turn } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useToast } from "../../kit/overlay.tsx";
import { highlightQuote } from "./citations.ts";
import { t } from "./text.ts";
import type { Row } from "./timeline.ts";

export function useCitation(
  source: Citation | undefined,
  rows: Row[],
  turns: Turn[],
  pending = false,
) {
  const toast = useToast();
  const seen = useRef<Citation | undefined>(undefined);
  useEffect(
    () => () => {
      if (!source) return;
      seen.current = undefined;
      CSS.highlights?.delete("quote");
    },
    [source],
  );
  useLayoutEffect(() => {
    if (!source || seen.current === source || pending) return;
    const row = rows.find((r) => r.key === source.entryId && r.turnId === source.turnId);
    const turn = turns.find((x) => x.turnId === source.turnId);
    if (
      !row ||
      turn?.undone ||
      turn?.undonePaths.length ||
      (source.whole && row.text !== source.text)
    ) {
      seen.current = source;
      toast(t.sourceGone);
      return;
    }
    let frame = 0,
      attempts = 0;
    const show = () => {
      const owner = [...document.querySelectorAll<HTMLElement>("[data-source]")].find(
        (n) =>
          n.dataset.source === source.entryId &&
          n.dataset.turn === source.turnId &&
          n.dataset.task === source.taskId,
      );
      const body = owner?.querySelector<HTMLElement>(".oc-say");
      if (!body && attempts++ < 12) {
        frame = requestAnimationFrame(show);
        return;
      }
      seen.current = source;
      if (!body || !highlightQuote(body, source)) toast(t.sourceGone);
    };
    frame = requestAnimationFrame(show);
    return () => cancelAnimationFrame(frame);
  }, [source, rows, turns, pending, toast]);
}
