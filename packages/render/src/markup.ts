import { PageClass, PageTag, type PageToken, ServiceError } from "@olivercode/contracts";

function invalid(): never {
  throw new ServiceError("invalid_visual");
}

const entities: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": "\u00a0",
};

// This grammar produces tokens only. Source HTML never enters a webview or the ledger.
export function pageTokens(source: string) {
  const tokens: PageToken[] = [];
  const stack: string[] = [];
  for (const [part] of source.matchAll(/<[^<>]*>|[^<>]+|[<>]/g)) {
    if (tokens.length >= 1200) invalid();
    if (!part.startsWith("<")) {
      tokens.push(
        part.replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, (entity) => entities[entity] ?? entity),
      );
      continue;
    }
    const match = /^<(\/?)([a-z][a-z0-9]*)(?:\s+class\s*=\s*(["'])([a-z]+)\3)?\s*(\/?)>$/i.exec(
      part,
    );
    if (!match) invalid();
    const tag = PageTag.safeParse(match[2]?.toLowerCase());
    if (!tag.success) invalid();
    if (match[1]) {
      if (match[4] || match[5] || stack.pop() !== tag.data) invalid();
      tokens.push({ end: tag.data });
      continue;
    }
    const style = PageClass.optional().safeParse(match[4]);
    if (!style.success || stack.length >= 20) invalid();
    if (tag.data !== "br" && tag.data !== "hr") {
      if (match[5]) invalid();
      stack.push(tag.data);
    }
    tokens.push(style.data ? { tag: tag.data, className: style.data } : { tag: tag.data });
  }
  if (stack.length || !tokens.some((token) => typeof token === "string" && token.trim())) invalid();
  return tokens;
}
