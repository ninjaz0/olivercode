import type { ClipboardEvent } from "react";
import { safeUrl } from "./timeline.ts";
export interface RichText {
  plain: string;
  html: string;
}
export function cell(value: string) {
  // Excel may evaluate a leading formula even after whitespace.
  return /^[\s\uFEFF]*[=+@-]/u.test(value) && !/^[-+]?\d+(?:\.\d+)?$/.test(value)
    ? `'${value}`
    : value;
}
export function tsv(rows: string[][]) {
  return rows
    .map((row) =>
      row
        .map((v) => {
          const value = cell(v);
          return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
        })
        .join("\t"),
    )
    .join("\r\n");
}
const allowed = new Set(
  "p br blockquote strong b i em del s ul ol li pre code h1 h2 h3 h4 h5 h6 table thead tbody tr th td hr a".split(
    " ",
  ),
);
function append(parent: HTMLElement, source: Node) {
  if (source.nodeType === Node.TEXT_NODE) {
    parent.append(source.textContent ?? "");
    return;
  }
  if (
    !(source instanceof Element) ||
    source.hasAttribute("data-skip-copy") ||
    source.matches("svg,script,style,iframe,input,.acts,.hvb")
  )
    return;
  if (source.matches(".oc-formula[data-source]")) {
    const code = document.createElement("code");
    code.textContent = source.getAttribute("data-source");
    parent.append(code);
    return;
  }
  const link = source.matches(".oc-link");
  if (source.matches("button") && !link) return;
  const name = link ? "a" : source.localName;
  const child = allowed.has(name) ? document.createElement(name) : parent;
  if (name === "a") {
    const href = safeUrl(source.getAttribute(link ? "title" : "href") ?? "");
    if (href) child.setAttribute("href", href);
  }
  for (const n of source.childNodes) append(child, n);
  if (child !== parent) parent.append(child);
}
function textOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  if (node.localName === "br") return "\n";
  if (node instanceof HTMLTableElement)
    return `${tsv([...node.rows].map((r) => [...r.cells].map((c) => textOf(c))))}\n`;
  const body = [...node.childNodes]
    .filter(
      (n) =>
        !(
          n.nodeType === Node.TEXT_NODE &&
          /^\s*\n\s*$/.test(n.textContent ?? "") &&
          node.matches("div,ol,ul,blockquote")
        ),
    )
    .map(textOf)
    .join("");
  if (node.localName === "li")
    return `${node.parentElement?.localName === "ol" ? `${String([...node.parentElement.children].indexOf(node) + 1)}.` : "•"} ${body.trim()}\n`;
  if (["p", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"].includes(node.localName))
    return `${body}\n`;
  return body;
}
export function rich(source: Node): RichText {
  const root = document.createElement("div");
  if (source instanceof DocumentFragment) {
    for (const n of source.childNodes) append(root, n);
  } else append(root, source);
  const plain = textOf(root).replace(/\n$/, "");
  for (const c of root.querySelectorAll("td,th")) {
    const value = c.textContent ?? "";
    if (value !== cell(value)) c.prepend("'");
  }
  return { html: root.innerHTML, plain };
}
export function copySelection(e: ClipboardEvent<HTMLElement>) {
  if (e.defaultPrevented) return;
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!e.currentTarget.contains(range.commonAncestorContainer)) return;
  // cloneContents omits every common ancestor. Recreate just those
  // containers, so a partial row still has a table and code keeps its pre.
  const common = range.commonAncestorContainer;
  let ancestor = common instanceof Element ? common : common.parentElement;
  let fragment: Node = range.cloneContents();
  while (ancestor && ancestor !== e.currentTarget) {
    if (allowed.has(ancestor.localName) || ancestor.matches(".oc-link")) {
      const wrapper = ancestor.cloneNode(false);
      wrapper.appendChild(fragment);
      fragment = wrapper;
    }
    ancestor = ancestor.parentElement;
  }
  const content = rich(fragment);
  if (!content.plain) return;
  e.clipboardData.setData("text/plain", content.plain);
  e.clipboardData.setData("text/html", content.html);
  e.preventDefault();
}
export async function writeRich(content: RichText) {
  if (navigator.clipboard.write && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([content.html], { type: "text/html" }),
          "text/plain": new Blob([content.plain], { type: "text/plain" }),
        }),
      ]);
      return;
    } catch {
      /* Some desktops only allow plain text. */
    }
  }
  await navigator.clipboard.writeText(content.plain);
}
