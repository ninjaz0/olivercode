import type { BlockContent, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toMarkdown } from "mdast-util-to-markdown";
import { z } from "zod";
import { secureLink } from "./driver.ts";

type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = Mark & { text?: string; marks?: Mark[]; content?: Node[] };
const mark = z.object({ type: z.string(), attrs: z.record(z.string(), z.unknown()).optional() });
const shape = mark.extend({
  text: z.string().optional(),
  marks: z.array(mark).optional(),
  content: z.array(z.unknown()).optional(),
});

export function toAdf(source: string) {
  let warning = /~~[^\n]+~~|^\s*\|?\s*:?-{3,}:?\s*\||^\s*[-*+] \[[ xX]\]/m.test(source);
  function convert(n: RootContent, marks: Mark[] = []): Node[] {
    const children = (more: Mark[] = marks) =>
      "children" in n ? n.children.flatMap((child) => convert(child, more)) : [];
    function literal() {
      warning = true;
      const text = source.slice(n.position?.start.offset, n.position?.end.offset);
      return [{ type: "text", text: text || source }];
    }
    switch (n.type) {
      case "text":
        return n.value
          .split(/(\r?\n)/)
          .filter(Boolean)
          .map((text) =>
            text.endsWith("\n")
              ? { type: "hardBreak" }
              : { type: "text", text, ...(marks.length && { marks }) },
          );
      case "break":
        return [{ type: "hardBreak" }];
      case "paragraph":
        return [{ type: "paragraph", content: children() }];
      case "heading":
        return [{ type: "heading", attrs: { level: n.depth }, content: children() }];
      case "strong":
      case "emphasis":
        return children([...marks, { type: n.type === "strong" ? "strong" : "em" }]);
      case "link":
        if (!secureLink(n.url) || n.title) return literal();
        return children([...marks, { type: "link", attrs: { href: n.url } }]);
      case "inlineCode":
        if (marks.length) return literal();
        return [{ type: "text", text: n.value, marks: [{ type: "code" }] }];
      case "code":
        if (n.meta) warning = true;
        return [
          {
            type: "codeBlock",
            attrs: { language: n.lang ?? "" },
            content: n.value ? [{ type: "text", text: n.value }] : [],
          },
        ];
      case "list":
        return [
          {
            type: n.ordered ? "orderedList" : "bulletList",
            ...(n.ordered && { attrs: { order: n.start ?? 1 } }),
            content: children(),
          },
        ];
      case "listItem":
      case "blockquote":
        return [{ type: n.type, content: children() }];
      case "thematicBreak":
        return [{ type: "rule" }];
      default:
        return literal();
    }
  }
  const content = fromMarkdown(source).children.flatMap((n) => {
    const converted = convert(n);
    return converted.some((x) => x.type === "text")
      ? [{ type: "paragraph", content: converted }]
      : converted;
  });
  return {
    doc: {
      type: "doc",
      version: 1,
      content: content.length ? content : [{ type: "paragraph", content: [] }],
    },
    warning,
  };
}

export function fromAdf(value: unknown) {
  if (value == null) return { body: "", warning: false };
  let warning = false;
  function raw(item: unknown) {
    warning = true;
    return JSON.stringify(item);
  }
  function inline(item: unknown): PhrasingContent {
    const n = shape.parse(item);
    if (n.type === "hardBreak") return { type: "break" };
    if (n.type !== "text" || !n.text) return { type: "text", value: raw(item) };
    let child: PhrasingContent = { type: "text", value: n.text };
    for (const m of n.marks ?? []) {
      if (m.type === "code" && child.type === "text") child = { type: "inlineCode", value: n.text };
      else if (m.type === "strong" || m.type === "em")
        child = { type: m.type === "em" ? "emphasis" : "strong", children: [child] };
      else if (m.type === "link" && typeof m.attrs?.href === "string" && secureLink(m.attrs.href))
        child = { type: "link", url: m.attrs.href, children: [child] };
      else warning = true;
    }
    return child;
  }
  function block(item: unknown, depth = 0): BlockContent {
    if (depth > 24) throw new Error();
    const n = shape.parse(item);
    const content = n.content ?? [];
    if (n.marks?.length) warning = true;
    switch (n.type) {
      case "paragraph":
        return { type: "paragraph", children: content.map(inline) };
      case "heading":
        return {
          type: "heading",
          depth: z
            .union([
              z.literal(1),
              z.literal(2),
              z.literal(3),
              z.literal(4),
              z.literal(5),
              z.literal(6),
            ])
            .parse(n.attrs?.level),
          children: content.map(inline),
        };
      case "rule":
        return { type: "thematicBreak" };
      case "blockquote":
        return { type: "blockquote", children: content.map((c) => block(c, depth + 1)) };
      case "bulletList":
      case "orderedList":
        return {
          type: "list",
          ordered: n.type === "orderedList",
          start: typeof n.attrs?.order === "number" ? n.attrs.order : 1,
          spread: false,
          children: content.map((c) => {
            const li = shape.parse(c);
            if (li.type !== "listItem") throw new Error();
            return {
              type: "listItem",
              spread: false,
              children: (li.content ?? []).map((b) => block(b, depth + 1)),
            };
          }),
        };
      case "codeBlock":
        return {
          type: "code",
          lang: typeof n.attrs?.language === "string" ? n.attrs.language : null,
          value: content.map((c) => z.object({ text: z.string() }).parse(c).text).join(""),
        };
      default:
        return { type: "paragraph", children: [{ type: "text", value: raw(item) }] };
    }
  }
  try {
    const doc = z
      .object({ type: z.literal("doc"), version: z.literal(1), content: z.array(z.unknown()) })
      .parse(value);
    const body = toMarkdown(
      { type: "root", children: doc.content.map((c) => block(c)) },
      { bullet: "-", emphasis: "*", strong: "*" },
    ).replace(/\n$/, "");
    return { body, warning };
  } catch {
    return { body: raw(value), warning: true };
  }
}
