import { palette, preset } from "@olivercode/appearance";
import { type Element, xml } from "../panels/FilesPanel/xml.ts";
import type { Expression } from "./expressions.ts";

export type Request = Pick<Expression, "content" | "kind" | "block"> & { dark: boolean };
export type Result = { math: Element } | { svg: string };
const mathTags = new Set(
  "math semantics mrow mi mn mo mtext mspace mfrac msub msup msubsup mover munder munderover msqrt mroot mstyle mtable mtr mtd menclose mpadded mphantom mmultiscripts mprescripts none".split(
    " ",
  ),
);
const mathKeys = new Set(
  "display mathvariant stretchy accent accentunder movablelimits fence separator form symmetric lspace rspace width height depth linethickness notation rowspacing columnspacing columnalign displaystyle scriptlevel mathsize".split(
    " ",
  ),
);
function mathTree(node: Element): Element {
  if (!mathTags.has(node.tag)) throw Error();
  return {
    tag: node.tag,
    attr: Object.fromEntries(
      Object.entries(node.attr).filter(
        ([k, v]) => mathKeys.has(k) && /^[a-zA-Z0-9 .+%-]{1,100}$/.test(v),
      ),
    ),
    parts: node.parts
      .filter((child) => typeof child === "string" || child.tag !== "annotation")
      .map((child) => (typeof child === "string" ? child : mathTree(child))),
  };
}
async function tex({ content, block }: Request) {
  if (
    content.length > 2048 ||
    /\\(?:href|url|html\w*|includegraphics|def|gdef|let|renewcommand|newcommand|providecommand|require|input)\b/i.test(
      content,
    )
  )
    throw Error();
  const { default: katex } = await import("katex");
  const result = katex.renderToString(content, {
    output: "mathml",
    displayMode: block,
    throwOnError: true,
    trust: false,
    strict: "error",
    maxSize: 8,
    maxExpand: 128,
  });
  if (result.length > 131072) throw Error();
  const span = xml(new TextEncoder().encode(result)).parts[0];
  const math = typeof span === "object" && span.parts[0];
  if (!math || typeof math === "string" || math.tag !== "math") throw Error();
  return { math: mathTree(math) };
}
async function mermaid({ content, dark }: Request) {
  // Only the flowchart grammar, no directives, links, styling or raw markup.
  if (
    content.length > 4096 ||
    content.split("\n").length > 80 ||
    !/^(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)\b/.test(content) ||
    !/(?:-->|---|==>|-\.->)/.test(content) ||
    /[%<@&\\]|:::|\b(?:classDef|class|style|linkStyle|click|href|call|url|javascript)\b/i.test(
      content,
    )
  )
    throw Error();
  const { parseMermaid, renderMermaidSVG } = await import("beautiful-mermaid");
  const graph = parseMermaid(content);
  if (graph.nodes.size > 64 || graph.edges.length > 96 || !graph.nodes.size) throw Error();
  const colors = palette(preset("default", dark ? "dark" : "light"), {}, "default");
  const svg = renderMermaidSVG(content, {
    font: "system-ui",
    bg: colors.bg,
    fg: colors.ink,
    accent: colors.vars["--blue"],
  }).replace(/@import[^\n]*\n/g, "");
  if (
    svg.length > 262144 ||
    /@import|(?:href|src|\bon\w+)\s*=|url\((?!#arrowhead(?:-start)?\))|<!|<\?|<(?!\/?(?:svg|style|g|defs|marker|polygon|polyline|circle|ellipse|path|rect|text|line|tspan)\b)/i.test(
      svg,
    )
  )
    throw Error();
  const size = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (
    !size ||
    !(
      Number(size[1]) <= 4096 &&
      Number(size[2]) <= 4096 &&
      Number(size[1]) * Number(size[2]) <= 8000000
    )
  )
    throw Error();
  return { svg };
}
export async function typeset(input: Request): Promise<Result> {
  return input.kind === "tex" ? tex(input) : mermaid(input);
}
