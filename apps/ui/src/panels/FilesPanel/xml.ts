import { SAXParser } from "sax";
import { type Archive, limit, safeMember } from "./archive.ts";

export interface Element {
  tag: string;
  attr: Record<string, string>;
  parts: (Element | string)[];
}
export const children = (node: Element) => node.parts.filter((p) => typeof p !== "string");
export function* nodes(node: Element, tag: string): Generator<Element> {
  for (const item of node.parts)
    if (typeof item !== "string") {
      if (item.tag === tag) yield item;
      yield* nodes(item, tag);
    }
}
export function textOf(node: Element): string {
  return node.parts.map((part) => (typeof part === "string" ? part : textOf(part))).join("");
}
export function xml(data: Uint8Array, consume?: (node: Element) => boolean) {
  const parser = new SAXParser(true, {
    xmlns: false,
    position: false,
    strictEntities: true,
    maxBufferLength: 65536,
  });
  const tree: Element = { tag: "", attr: {}, parts: [] };
  const stack = [tree];
  let count = 0,
    attributes = 0,
    retained = 0;
  const previous: number[] = [];
  parser.ondoctype = (doctype) => {
    if (/^\s*html\s*$/i.test(doctype)) return;
    throw new Error("unsupported");
  };
  parser.onopentagstart = () => {
    attributes = 0;
  };
  parser.onattribute = () => limit(++attributes <= 128);
  parser.onopentag = ({ name, attributes }) => {
    previous.push(retained);
    limit(stack.length < 64 && ++count <= (consume ? 8000000 : 100000) && ++retained <= 100000);
    stack.push({ tag: name.slice(name.lastIndexOf(":") + 1), attr: attributes, parts: [] });
  };
  function add(s: string) {
    if (!s) return;
    if (consume && !s.trim() && stack.at(-1)?.tag !== "t") return;
    limit(++retained <= 200000);
    stack.at(-1)?.parts.push(s);
  }
  parser.ontext = parser.oncdata = add;
  parser.onclosetag = () => {
    const node = stack.pop(),
      before = previous.pop();
    if (!node || before === undefined) throw new Error("invalid");
    if (consume?.(node)) retained = before;
    else stack.at(-1)?.parts.push(node);
  };
  const encoding = data[0] === 255 ? "utf-16le" : data[0] === 254 ? "utf-16be" : "utf-8";
  const decoder = new TextDecoder(encoding, { fatal: true });
  for (let i = 0; i < data.length; i += 65536)
    parser.write(decoder.decode(data.subarray(i, i + 65536), { stream: true }));
  parser.write(decoder.decode()).close();
  return tree;
}
// Resolve only internal package parts. Never turn these names into OS paths.
export function resolvePart(owner: string, link?: string) {
  if (!link || /[:\\?#]/.test(link)) return;
  const dir = link.startsWith("/") ? [] : owner.split("/").slice(0, -1);
  for (const p of decodeURIComponent(link).replace(/^\//, "").split("/")) {
    if (p === ".") continue;
    if (p === "..") {
      if (!dir.pop()) return;
    } else dir.push(p);
  }
  const path = dir.join("/");
  return safeMember(path) ? path : undefined;
}
export async function links(zip: Archive, owner: string) {
  const result = new Map<string, string>();
  const path = owner.replace(/[^/]+$/, (name) => `_rels/${name}.rels`);
  if (!zip.named(path)) return result;
  for (const { attr } of nodes(xml(await zip.part(path, 1024 * 1024)), "Relationship")) {
    const target = resolvePart(owner, attr.Target);
    if (target && attr.Id && !attr.TargetMode?.match(/external/i)) result.set(attr.Id, target);
  }
  return result;
}
