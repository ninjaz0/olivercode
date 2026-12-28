import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { rich } from "./clipboard.ts";
import { safeUrl } from "./timeline.ts";

// A virtualized reply may be outside the DOM. Rebuild only the sanitized Markdown.
export function renderAnswer(text: string) {
  const doc = new DOMParser().parseFromString(
    renderToStaticMarkup(
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        urlTransform={(url) => safeUrl(url) ?? ""}
        components={{ img: ({ alt }) => <>{alt}</> }}
      >
        {text}
      </Markdown>,
    ),
    "text/html",
  );
  return rich(doc.body);
}
