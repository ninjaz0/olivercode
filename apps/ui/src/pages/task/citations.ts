import type { Citation } from "@olivercode/contracts";
import type { DraftStore, Part } from "../../composer/draft.ts";
import { t } from "./text.ts";

export type Quoted = Extract<Part, { reference: string }> & { source: Citation };
export function quoted(source: Citation, label = t.quote): Quoted {
  return {
    id: crypto.randomUUID(),
    label,
    source,
    reference: [label, ...source.text.split(/\r?\n/).map((l) => `> ${l}`)].join("\n"),
  };
}
export function anchored(text: string, start: number, length: number) {
  return {
    start,
    text: text.slice(start, start + length),
    before: text.slice(Math.max(0, start - 32), start),
    after: text.slice(start + length, start + length + 32),
  };
}
export function locateQuote(full: string, source: ReturnType<typeof anchored>) {
  const { start, text, before, after } = source;
  if (
    !text ||
    start < before.length ||
    full.slice(start - before.length, start + text.length + after.length) !== before + text + after
  )
    return;
  return { start, end: start + text.length };
}

export function citeRange(body: Element, range: Range): Citation | undefined {
  const entry = body.closest<HTMLElement>("[data-source]")?.dataset;
  if (!entry?.source || !entry.task || !entry.turn) return;
  const page = body.querySelector<HTMLElement>("[data-chunk]");
  const root = page ?? body;
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  const selected = range.toString();
  if (!selected.trim()) return;
  return {
    taskId: entry.task,
    turnId: entry.turn,
    entryId: entry.source,
    chunk: page ? Number(page.dataset.chunk) : undefined,
    ...anchored(root.textContent ?? "", prefix.toString().length, selected.length),
  };
}

export function highlightQuote(body: HTMLElement, source: Citation) {
  const root = body.querySelector<HTMLElement>("[data-chunk]") ?? body;
  if (source.whole) {
    root.scrollIntoView({ block: "center" });
    return true;
  }
  const at = locateQuote(root.textContent ?? "", source);
  if (!at) return false;
  const range = new Range();
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
    const end = offset + (n.textContent?.length ?? 0);
    if (at.start >= offset && at.start < end) range.setStart(n, at.start - offset);
    if (at.end <= end) {
      range.setEnd(n, at.end - offset);
      const scroll = body.closest<HTMLElement>(".oc-scroll,.oc-side-log");
      if (scroll)
        scroll.scrollTop +=
          range.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top -
          scroll.clientHeight / 3;
      CSS.highlights?.set("quote", new Highlight(range));
      return true;
    }
    offset = end;
  }
  return false;
}

// Only an opaque per-window token goes in the private clipboard format.
const key = "application/x-olivercode-citation";
let copied: { token: string; part: Quoted } | undefined;
export async function copyQuote(part: Quoted) {
  const text = part.reference;
  const token = crypto.randomUUID();
  let done = false;
  function write(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData(key, token);
    event.preventDefault();
    copied = { token, part };
    done = true;
  }
  document.addEventListener("copy", write, true);
  try {
    document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", write, true);
  }
  if (!done) await navigator.clipboard.writeText(text);
}
export function pasteQuote(event: ClipboardEvent, draft: DraftStore) {
  const record = copied;
  if (
    !record ||
    event.clipboardData?.getData("text/plain").replaceAll("\r\n", "\n") !== record.part.reference ||
    event.clipboardData.getData(key) !== record.token
  )
    return;
  event.preventDefault();
  draft.add({ ...record.part, id: crypto.randomUUID() });
}
