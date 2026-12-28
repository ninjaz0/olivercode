import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { prepare } from "../../render/expressions.ts";
import { rich } from "./clipboard.ts";
import { safeUrl } from "./timeline.ts";
import { pageBlocks } from "./webpage.ts";

// A virtualized reply may be outside the DOM. Rebuild only the sanitized Markdown.
export function renderAnswer(text: string) {
  const { markdown, terms } = prepare(text);
  const doc = new DOMParser().parseFromString(
    renderToStaticMarkup(
      <Markdown
        remarkPlugins={[remarkGfm, pageBlocks]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        urlTransform={(url) => safeUrl(url) ?? ""}
        components={{
          img: ({ alt }) => <>{alt}</>,
          code: ({ children }) => {
            const term =
              typeof children === "string" && Object.hasOwn(terms, children)
                ? terms[children]
                : undefined;
            return <code>{term?.source ?? children}</code>;
          },
        }}
      >
        {markdown}
      </Markdown>,
    ),
    "text/html",
  );
  return rich(doc.body);
}
