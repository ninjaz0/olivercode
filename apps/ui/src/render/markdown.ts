import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { type Expression, prepare } from "./expressions.ts";

export interface Part {
  tag: string;
  text?: string;
  term?: Expression;
  parts?: Part[];
}
type Section = { type: string; value?: string; alt?: string | null; children?: Section[] };
const tags: Record<string, string> = {
  heading: "h3",
  paragraph: "p",
  strong: "strong",
  emphasis: "em",
  delete: "s",
  blockquote: "blockquote",
  list: "ul",
  listItem: "li",
  code: "pre",
  inlineCode: "code",
  table: "table",
  tableRow: "tr",
  tableCell: "td",
  thematicBreak: "hr",
  break: "br",
};

export function parseMarkdown(text: string) {
  if (text.length > 262144) throw new Error("limit");
  const { markdown, terms } = prepare(text);
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  let count = 0;
  function view(node: Section, depth: number): Part {
    if (depth > 32 || ++count > 8000) throw new Error("limit");
    const value = node.value;
    if (node.type === "inlineCode" && value && Object.hasOwn(terms, value))
      return { tag: "span", term: terms[value] };
    // Markdown links and images degrade to their visible labels. No input attributes are kept.
    if (node.type === "html" || node.type === "definition") return { tag: "span", text: "" };
    const tag = Object.hasOwn(tags, node.type) ? (tags[node.type] ?? "span") : "span";
    return {
      tag,
      text: value ?? node.alt ?? undefined,
      parts: node.children?.map((item) => view(item, depth + 1)),
    };
  }
  return tree.children.map((item) => view(item, 0));
}
