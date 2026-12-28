import { type RefObject, useEffect, useState } from "react";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

function element(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}
function block(root: HTMLElement, node: Node) {
  let current = element(node);
  while (current && current.parentElement !== root) current = current.parentElement;
  return current ? Array.from(root.children).indexOf(current) + 1 : 0;
}
function placeIn(root: HTMLElement, range: Range, lines: boolean) {
  if (lines) {
    const first = element(range.startContainer)?.closest<HTMLElement>("[data-index]");
    const last = element(range.endContainer)?.closest<HTMLElement>("[data-index]");
    return first && last
      ? t.lines(Number(first.dataset.index) + 1, Number(last.dataset.index) + 1)
      : "";
  }
  if (root.tagName === "PRE") {
    const before = range.cloneRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const first = before.toString().split("\n").length;
    return t.lines(first, first + range.toString().split("\n").length - 1);
  }
  if (root.tagName !== "ARTICLE") return "";
  const first = block(root, range.startContainer),
    last = block(root, range.endContainer);
  return first && last ? t.blocks(first, last) : "";
}
export function Excerpt({
  root,
  place,
  cite,
  lines = false,
}: {
  root: RefObject<HTMLElement | null>;
  place: string;
  cite: Source["cite"];
  lines?: boolean;
}) {
  const [selected, set] = useState<{ text: string; where: string }>();
  const toast = useToast();
  useEffect(() => {
    function selection() {
      const sel = document.getSelection(),
        node = root.current;
      if (
        !node ||
        !sel?.rangeCount ||
        sel.isCollapsed ||
        !node.contains(sel.anchorNode) ||
        !node.contains(sel.focusNode)
      ) {
        set(undefined);
        return;
      }
      const where = placeIn(node, sel.getRangeAt(0), lines);
      set({ text: sel.toString().slice(0, 16001), where });
    }
    set(undefined);
    document.addEventListener("selectionchange", selection);
    return () => document.removeEventListener("selectionchange", selection);
  }, [root, lines]);
  if (lines && !selected?.text.trim()) return null;
  return (
    <Button
      size="sm"
      className={lines ? "fv-quote" : undefined}
      disabled={!selected?.text.trim()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!selected) return;
        if (selected.text.length > 16000) toast(t.tooMuch);
        else cite([place, selected.where].filter(Boolean).join(" · "), selected.text);
      }}
    >
      {t.quoteText}
    </Button>
  );
}
