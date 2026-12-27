import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { type Token, visibleText } from "./display.ts";

const highlighter = hljs.newInstance();
for (const [name, language] of Object.entries({
  bash,
  cpp,
  csharp,
  css,
  go,
  java,
  javascript,
  json,
  markdown,
  powershell,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
}))
  highlighter.registerLanguage(name, language);
highlighter.registerAliases(["vue", "svelte", "svg"], { languageName: "xml" });
highlighter.registerAliases(["c", "h"], { languageName: "cpp" });

const colors = new Map([
  ["keyword", "kw"],
  ["selector-tag", "tg"],
  ["tag", "tg"],
  ["name", "tg"],
  ["meta", "kw"],
  ["string", "str"],
  ["regexp", "str"],
  ["literal", "kw"],
  ["comment", "com"],
  ["quote", "com"],
  ["attr", "at"],
  ["attribute", "at"],
  ["number", "at"],
  ["built_in", "fn"],
  ["title", "fn"],
  ["selector-class", "fn"],
  ["section", "fn"],
  ["type", "fn"],
]);

// Collect offsets only. No HTML parser, HTML string or user-controlled CSS class reaches React.
class Ranges {
  readonly stack: (string | undefined)[] = [];
  readonly spans: { end: number; style?: string }[] = [];
  length = 0;
  startScope(name: string) {
    this.stack.push(colors.get(name.split(".")[0] ?? "") ?? this.stack.at(-1));
  }
  endScope() {
    this.stack.pop();
  }
  openNode(name: string) {
    this.startScope(name);
  }
  closeNode() {
    this.endScope();
  }
  addText(text: string) {
    this.length += text.length;
    this.spans.push({ end: this.length, style: this.stack.at(-1) });
  }
  __addSublanguage(emitter: Ranges) {
    for (const span of emitter.spans) this.spans.push({ ...span, end: this.length + span.end });
    this.length += emitter.length;
  }
  finalize() {}
  toHTML() {
    return "";
  }
}
highlighter.configure({ __emitter: Ranges });

export type Interval = [number, number];
export function tokens(path: string, value: string, changes: Interval[], search: string): Token[] {
  const language = path.split(".").at(-1)?.toLowerCase();
  let spans: Ranges["spans"] = [];
  if (language && highlighter.getLanguage(language)) {
    const emitter = highlighter.highlight(value, { language })._emitter;
    if (emitter instanceof Ranges && emitter.length === value.length && emitter.spans.length <= 128)
      spans = emitter.spans;
  }
  const found: Interval[] = [];
  if (search) {
    const haystack = value.toLowerCase();
    for (
      let i = haystack.indexOf(search);
      i >= 0 && found.length < 64;
      i = haystack.indexOf(search, i + search.length)
    )
      found.push([i, i + search.length]);
  }
  const cuts = new Set([
    0,
    value.length,
    ...changes.flat(),
    ...found.flat(),
    ...spans.map((s) => s.end),
  ]);
  const result: Token[] = [];
  let at = 0,
    index = 0;
  for (const end of [...cuts].sort((a, b) => a - b)) {
    if (end <= at || end > value.length) continue;
    while ((spans[index]?.end ?? Infinity) <= at) index++;
    const style = spans[index]?.style;
    const changed = changes.some(([lo, hi]) => at >= lo && at < hi);
    const match = found.some(([lo, hi]) => at >= lo && at < hi);
    const text = visibleText(value.slice(at, end));
    const last = result.at(-1);
    if (last && last.style === style && last.changed === changed && last.match === match)
      last.text += text;
    else result.push({ text, style, changed, match });
    at = end;
  }
  return result;
}
