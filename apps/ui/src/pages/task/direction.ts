import { t } from "./text.ts";

const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
// Count words, not bytes or the first strong character. Code and paths are
// isolated at display time; the value in storage and the clipboard never changes.
export function direction(value: string) {
  const sample = value
    .slice(0, 8192)
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)|`[^`\n]*(?:`|$)/gu, " ")
    .replace(/(?:https?:\/\/|www\.|[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/)[^\s，。！？]+/giu, " ");
  let score = 0;
  for (const token of sample.matchAll(/\p{L}[\p{L}\p{M}]*/gu)) {
    const word = token[0];
    if (rtl.test(word)) score--;
    else score += /\p{Script=Han}/u.test(word) ? Math.min(5, word.length) : 1;
  }
  return score < 0 ? "rtl" : "ltr";
}

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};
function visible(node: Node): string {
  if (node.tagName === "code" || node.tagName === "pre") return " ";
  return node.value ?? node.children?.map(visible).join("") ?? "";
}
export function typography() {
  function visit(node: Node) {
    const name = node.tagName ?? "";
    if (name === "blockquote") {
      const first = node.children?.find((n) => n.tagName === "p")?.children?.[0];
      const m =
        first?.type === "text" &&
        first.value?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)/i);
      if (m && first) {
        const warning = /warning|caution/i.test(m[1] ?? "");
        node.properties = { className: [warning ? "oc-alert-warning" : "oc-alert-note"] };
        first.value = first.value?.replace(m[0], warning ? t.warning : t.hint);
      }
    }
    if (/^(?:p|li|h[1-6]|td|th|blockquote|pre|code)$/.test(name)) {
      node.properties = { ...node.properties, dir: direction(visible(node)) };
    }
    for (const child of node.children ?? []) visit(child);
  }
  return visit;
}
