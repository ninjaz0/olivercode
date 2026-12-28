import { prose } from "./ReadAloudText.ts";

type Run = { node: Text; start: number; offset: number; length: number };
const name = "oc-reading";

// Align sanitized prose with rendered text. A continuous span takes one entry,
// even in a long paragraph. Links contribute their labels, never their targets.
export function followText(container: HTMLElement, text: string, markdown: string) {
  const doc = container.ownerDocument;
  const nodes = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const runs: Run[] = [];
  const page = Number(container.querySelector<HTMLElement>("[data-chunk]")?.dataset.chunk ?? 0);
  let cursor = page ? prose(markdown.slice(0, page * 16384)).length : 0;
  for (let node = nodes.nextNode(); node && cursor < text.length; node = nodes.nextNode()) {
    if (
      !(node instanceof Text) ||
      node.parentElement?.closest(
        'code,pre,button:not(.oc-link),[data-skip-copy],[aria-hidden="true"]',
      )
    )
      continue;
    const raw = node.data;
    for (let i = 0; i < raw.length && cursor < text.length; i++) {
      if (raw[i] !== text[cursor]) {
        if (/\s/.test(raw[i] ?? "")) continue;
        while (text[cursor] === " ") cursor++;
        if (raw[i] !== text[cursor]) {
          // A formatted table separator, escaped punctuation or formula may
          // have disappeared. Only resync at a full, nearby visible fragment.
          if (i + 4 > raw.length) continue;
          const next = text.slice(cursor, cursor + 160).indexOf(raw.slice(i, i + 4));
          if (next < 0) continue;
          cursor += next;
        }
      }
      const prior = runs.at(-1);
      if (
        prior?.node === node &&
        prior.start + prior.length === cursor &&
        prior.offset + prior.length === i
      )
        prior.length++;
      else runs.push({ node, start: cursor, offset: i, length: 1 });
      cursor++;
    }
  }
  function index(node: Node, offset: number) {
    const point = doc.createRange();
    point.setStart(node, offset);
    point.collapse(true);
    for (const run of runs) {
      if (run.node === node && offset < run.offset + run.length)
        return run.start + Math.max(0, offset - run.offset);
      if (point.comparePoint(run.node, run.offset) >= 0) return run.start;
    }
  }
  function locate(at: number) {
    let lo = 0,
      hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const run = runs[mid];
      if (run && run.start + run.length <= at) lo = mid + 1;
      else hi = mid;
    }
    const run = runs[lo];
    if (!run?.node.isConnected || at < run.start - 1) return;
    return { node: run.node, offset: run.offset + Math.max(0, at - run.start) };
  }
  function mark(at: number, length: number, force = false) {
    if (!container.isConnected) return;
    const first = locate(at);
    if (!first) return;
    const last = locate(at + Math.max(0, length - 1)) ?? first;
    if (first.offset >= first.node.length || last.offset >= last.node.length) return;
    const range = doc.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    if (globalThis.CSS?.highlights) CSS.highlights.set(name, new Highlight(range));
    const rect = range.getBoundingClientRect();
    let view = container.parentElement;
    while (view && !/(auto|scroll)/.test(getComputedStyle(view).overflowY))
      view = view.parentElement;
    const box = view?.getBoundingClientRect();
    if (box && (force || rect.top < box.top + 12 || rect.bottom > box.bottom - 12))
      view?.scrollBy({
        top: rect.top - box.top - box.height * 0.4,
        behavior: force ? "smooth" : "instant",
      });
  }
  function clicks(seek: (at: number) => void) {
    function jump(event: MouseEvent) {
      if (
        !window.getSelection()?.isCollapsed ||
        !(event.target instanceof Element) ||
        event.target.closest("a,button,code,pre")
      )
        return;
      const point = doc.caretPositionFromPoint?.(event.clientX, event.clientY);
      if (!point || !container.contains(point.offsetNode)) return;
      const at = index(point.offsetNode, point.offset);
      if (at !== undefined) seek(at);
    }
    container.addEventListener("click", jump);
    return () => {
      container.removeEventListener("click", jump);
      globalThis.CSS?.highlights?.delete(name);
    };
  }
  return { index, mark, clicks };
}
